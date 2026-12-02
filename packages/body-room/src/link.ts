/**
 * The room's side of a phone-to-desktop body link, for an app's `defineGame` (ported from Mirror's
 * `game/server.ts`). It tracks the room's owner (the first to join), the owner's `phone` seat and
 * its newest valid frame, the phone's status, pings and pongs, relays the phone's stats to the
 * owner's `screen` seats, and refuses anyone else's seat. The app keeps one in its state and calls
 * it from its callbacks; everything game-specific stays in the app.
 */
import type { GamePlayer } from '@stacks/game-server';
import { AWAY_MS, DEVICE, PHONE_STATUSES, validStats, type PhoneStats, type PhoneStatus, type ReportedStatus } from './phone';
import { validInput, type WireFrame } from './wire';

/** Events the link sends a seat. */
export type LinkEvent = { pong: { c: number; s: number } } | { stats: PhoneStats } | { notYours: true };

/** The part of `GameRoom` the link uses. */
export interface LinkRoom {
  readonly players: readonly GamePlayer[];
  readonly elapsedMs: number;
  send(playerId: string, event: LinkEvent): void;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export class PhoneLink {
  /** The user who owns the room (the first to join). */
  owner: string | null = null;
  /** The owner's phone seat, once it has joined. */
  phone: string | null = null;
  /** The newest frame from the phone. */
  frame: WireFrame | null = null;
  /** What the phone last said about itself (and its message, with `failed` / `forbidden`). */
  reported: ReportedStatus | null = null;
  msg: string | undefined;
  /** When we last heard from the phone at all (server ms). */
  heardAt = 0;
  /** When the owner's screen seat went (server ms; null while one is here or none has come yet). */
  screenGoneAt: number | null = null;

  constructor(
    private readonly room: LinkRoom,
    private readonly opts: { awayMs?: number } = {},
  ) {}

  /** Is this seat the owner's? */
  mine(p: Pick<GamePlayer, 'userId'>): boolean {
    return this.owner !== null && p.userId === this.owner;
  }

  isPhone(p: Pick<GamePlayer, 'id'>): boolean {
    return p.id === this.phone;
  }

  /** The owner's screen seat? (The app's desktop controls.) */
  isScreen(p: GamePlayer): boolean {
    return this.mine(p) && p.device === DEVICE.screen;
  }

  /** The owner's connected screen seats. */
  screens(): GamePlayer[] {
    return this.room.players.filter((s) => this.isScreen(s));
  }

  /** `onJoin`: false (and told `notYours`) when the seat isn't the owner's. */
  join(p: GamePlayer): boolean {
    if (this.owner === null) this.owner = p.userId;
    if (!this.mine(p)) {
      this.room.send(p.id, { notYours: true });
      return false;
    }
    if (p.device === DEVICE.screen) this.screenGoneAt = null;
    if (p.device === DEVICE.phone) {
      // A new phone (or the same one rejoining after its seat was let go) starts over.
      this.phone = p.id;
      this.frame = null;
      this.reported = null;
      this.msg = undefined;
      this.heardAt = this.room.elapsedMs;
    }
    return true;
  }

  /** `onLeave`. */
  leave(p: GamePlayer): void {
    if (this.isScreen(p) && !this.room.players.some((s) => s.id !== p.id && this.isScreen(s))) this.screenGoneAt = this.room.elapsedMs;
    if (p.id === this.phone) {
      this.phone = null;
      this.frame = null;
      this.reported = null;
      this.msg = undefined;
    }
  }

  /** `onInput`: the frame when it is the owner's phone's, well formed and newer; else null. */
  input(p: GamePlayer, input: unknown): WireFrame | null {
    if (p.id !== this.phone || !validInput(input)) return null;
    this.heardAt = this.room.elapsedMs;
    // A new stream starts from 0; otherwise keep only newer frames (inputs may arrive out of order).
    if (this.frame && input.s <= this.frame.s && input.s !== 0) return null;
    this.frame = { ...input, at: Math.round(this.room.elapsedMs * 10) / 10 };
    return this.frame;
  }

  /**
   * `onEvent`: true when the link took the event (a ping from the owner's seats, the phone's status
   * or stats) or ignored it (anyone else's seat, any other phone event, a replaced phone seat, not
   * an object). False leaves it to the app: then it is an object from the owner's `screen` seat (the
   * desktop's controls), and nothing else.
   */
  event(p: GamePlayer, event: unknown): boolean {
    if (!isObj(event) || !this.mine(p)) return true;
    if ('ping' in event) {
      // Both seats ping: answer at once with the server's live clock.
      if (fin(event.ping)) this.room.send(p.id, { pong: { c: event.ping, s: this.room.elapsedMs } });
      if (p.id === this.phone) this.heardAt = this.room.elapsedMs;
      return true;
    }
    if (p.id !== this.phone) return !this.isScreen(p);
    this.heardAt = this.room.elapsedMs;
    if ('status' in event) {
      const st = event.status;
      if (typeof st !== 'string' || !PHONE_STATUSES.includes(st as PhoneStatus) || st === 'none' || st === 'away') return true;
      this.reported = st as ReportedStatus;
      this.msg = typeof event.message === 'string' ? event.message.slice(0, 200) : undefined;
      if (st !== 'live') this.frame = null;
      return true;
    }
    if ('stats' in event) {
      const stats = validStats(event.stats);
      if (stats) for (const seat of this.screens()) this.room.send(seat.id, { stats });
    }
    return true;
  }

  /** The phone's status as the screen sees it. */
  status(): PhoneStatus {
    if (!this.phone) return 'none';
    if (this.room.elapsedMs - this.heardAt > (this.opts.awayMs ?? AWAY_MS)) return 'away';
    return this.reported ?? 'starting';
  }

  /** The newest frame while the phone is live (what the screen's snapshot carries). */
  liveFrame(): WireFrame | null {
    return this.frame && this.status() === 'live' ? this.frame : null;
  }

  /** The phone's message with `failed` / `forbidden`. */
  message(): string | undefined {
    const ph = this.status();
    return this.msg && (ph === 'failed' || ph === 'forbidden') ? this.msg : undefined;
  }

  /** How long the owner's screen has been gone (ms), or null while it is here. */
  screenGoneMs(): number | null {
    return this.screenGoneAt === null ? null : this.room.elapsedMs - this.screenGoneAt;
  }
}
