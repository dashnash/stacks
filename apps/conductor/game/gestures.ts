/**
 * The music's state and the gestures (`docs/specs/198-conductor.md`, "The mapping", "Hands off the
 * phone", "Lost tracking"). The desktop owns this: it feeds every new frame's signals and ticks it
 * between frames. Timers run on the page's clock (`now`, ms); speeds already come from capture times.
 * Thresholds are loose on purpose: a mistaken gesture only changes a colour or a chord.
 */
import type { Conduct, ConductState, GestureKind } from './protocol';
import { PIECES, SECTIONS } from './music';
import type { Signals } from './signals';

export const UP_H = 0.9;
export const DOWN_H = -1.2;
export const BEGIN_MS = 1000;
export const NEXT_MS = 1500;
export const REST_MS = 1000;
export const STILL_MS = 1200;
export const STILL_V = 0.15;
/** Moving again past this releases a sustain (hysteresis over `STILL_V`). */
export const MOVE_V = 0.3;
export const STILL_MIN_H = -0.5;
export const SWEEP_DX = 2;
export const SWEEP_MS = 500;
export const SWEEP_PEAK_V = 4;
export const SWEEP_COOLDOWN_MS = 2000;
/** Lost this long pauses; paused this long ends the session. */
export const PAUSE_MS = 3000;
export const END_AWAY_MS = 60_000;
/** No new frame for this long counts as lost (body-room's `STALE_MS` is the drawing's). */
export const STALE_FRAME_MS = 500;

export type Cause = 'gesture' | 'desk' | 'lost' | 'back' | 'away';

export type ConductEvent =
  | { kind: 'gesture'; g: GestureKind; at: number; dir?: -1 | 1 }
  | { kind: 'state'; from: ConductState; to: ConductState; cause: Cause; at: number }
  | { kind: 'section'; sec: number; at: number }
  | { kind: 'piece'; piece: number; at: number };

export type Command = 'begin' | 'rest' | 'next' | 'section' | 'end';

interface Sample {
  t: number;
  x: number;
  h: number;
  v: number;
}

const both = (s: Signals) => s.L.present && s.R.present;

export class Conductor {
  st: ConductState = 'ready';
  piece = 0;
  sec = 0;
  /** Both hands up while playing: the swell's target (the audio ramps it). */
  crescendo = false;
  /** Holding still while playing: the voices hold their notes. */
  sustain = false;
  /** Since when the player has been lost (null: seen), and since when paused. */
  lostSince: number | null = null;
  pausedAt: number | null = null;
  /** Just back in view after a pause (for "Welcome back"), until the next begin. */
  welcome = false;
  private lastFrameAt: number | null = null;
  private hold: { kind: 'begin' | 'next' | 'rest' | 'still'; since: number } | null = null;
  private upLatch = false;
  /** The right hand still up after a next piece: no other until it comes down. */
  private nextLatch = false;
  private trails: { L: Sample[]; R: Sample[] } = { L: [], R: [] };
  private sweepAt = -Infinity;
  private events: ConductEvent[] = [];

  get conduct(): Conduct {
    return { st: this.st, piece: this.piece, sec: this.sec };
  }

  private emit(e: ConductEvent) {
    this.events.push(e);
  }

  private go(to: ConductState, cause: Cause, at: number) {
    if (to === this.st) return;
    const from = this.st;
    this.st = to;
    this.hold = null;
    this.sustain = false;
    this.crescendo = false;
    if (to === 'paused') this.pausedAt = at;
    else this.pausedAt = null;
    if (to === 'playing') this.welcome = false;
    this.emit({ kind: 'state', from, to, cause, at });
  }

  private nextSection(at: number) {
    this.sec = (this.sec + 1) % SECTIONS;
    this.emit({ kind: 'section', sec: this.sec, at });
  }

  private nextPiece(at: number) {
    this.piece = (this.piece + 1) % PIECES.length;
    this.sec = 0;
    this.emit({ kind: 'piece', piece: this.piece, at });
  }

  /** The desktop's controls. */
  command(c: Command, now: number) {
    if (c === 'begin' && this.st !== 'playing') this.go('playing', 'desk', now);
    else if (c === 'rest' && this.st === 'playing') this.go('rest', 'desk', now);
    else if (c === 'next') {
      this.nextPiece(now);
      this.go('rest', 'desk', now);
    } else if (c === 'section') this.nextSection(now);
    else if (c === 'end') this.go('ready', 'desk', now);
    return this.drain();
  }

  /** A held pose: true once it has lasted `ms`. */
  private held(kind: 'begin' | 'next' | 'rest' | 'still', on: boolean, now: number, ms: number): boolean {
    if (!on) {
      if (this.hold?.kind === kind) this.hold = null;
      return false;
    }
    if (this.hold?.kind !== kind) this.hold = { kind, since: now };
    return now - this.hold.since >= ms;
  }

  /** How far into the current hold (0-1), for a ring on the screen. */
  holdProgress(now: number): { kind: string; p: number } | null {
    if (!this.hold) return null;
    const ms = this.hold.kind === 'begin' ? BEGIN_MS : this.hold.kind === 'next' ? NEXT_MS : this.hold.kind === 'rest' ? REST_MS : STILL_MS;
    return { kind: this.hold.kind, p: Math.min(1, (now - this.hold.since) / ms) };
  }

  private sweep(s: Signals, now: number): -1 | 1 | 0 {
    for (const side of ['L', 'R'] as const) {
      const hand = s[side];
      const trail = this.trails[side];
      if (!hand.present) {
        trail.length = 0;
        continue;
      }
      trail.push({ t: now, x: hand.x, h: hand.h, v: hand.v });
      while (trail.length && now - trail[0]!.t > SWEEP_MS) trail.shift();
      if (now - this.sweepAt < SWEEP_COOLDOWN_MS) continue;
      const peak = Math.max(...trail.map((p) => p.v));
      if (peak < SWEEP_PEAK_V) continue;
      for (const p of trail) {
        const dx = hand.x - p.x;
        if (Math.abs(dx) > SWEEP_DX && Math.abs(dx) > 2 * Math.abs(hand.h - p.h)) {
          this.sweepAt = now;
          this.trails = { L: [], R: [] };
          return dx > 0 ? 1 : -1;
        }
      }
    }
    return 0;
  }

  /** A new frame's signals. */
  frame(s: Signals, now: number): ConductEvent[] {
    this.lastFrameAt = now;
    if (!s.seen) return this.tick(now, false);
    if (this.lostSince !== null) {
      this.lostSince = null;
      if (this.st === 'paused') {
        this.welcome = true;
        this.go('rest', 'back', now);
      }
    }
    const up = both(s) && s.L.h > UP_H && s.R.h > UP_H;
    const rightAlone = s.R.present && s.R.h > UP_H && (!s.L.present || s.L.h < 0);
    const down = (h: Signals['L']) => !h.present || h.h < DOWN_H;

    if (!rightAlone) this.nextLatch = false;
    if (this.st === 'ready' || this.st === 'rest') {
      if (this.held('begin', up, now, BEGIN_MS)) {
        this.emit({ kind: 'gesture', g: 'begin', at: now });
        this.upLatch = true;
        this.go('playing', 'gesture', now);
      } else if (!up && this.held('next', rightAlone && !this.nextLatch, now, NEXT_MS)) {
        this.emit({ kind: 'gesture', g: 'next', at: now });
        this.nextLatch = true;
        this.nextPiece(now);
        this.hold = null;
        this.go('rest', 'gesture', now);
      }
    } else if (this.st === 'playing') {
      // Crescendo: both hands up; counted each time they go up again after the begin.
      if (up && !this.upLatch) this.emit({ kind: 'gesture', g: 'crescendo', at: now });
      this.upLatch = up;
      this.crescendo = up;

      const dir = this.sweep(s, now);
      if (dir) {
        this.emit({ kind: 'gesture', g: 'sweep', at: now, dir });
        this.nextSection(now);
      }

      if (this.held('rest', down(s.L) && down(s.R), now, REST_MS)) {
        this.emit({ kind: 'gesture', g: 'rest', at: now });
        this.go('rest', 'gesture', now);
        return this.drain();
      }

      // Not while both hands are up: that is the crescendo, which a sustain would undo.
      const still = !up && both(s) && s.L.v < STILL_V && s.R.v < STILL_V && (s.L.h > STILL_MIN_H || s.R.h > STILL_MIN_H);
      if (this.sustain) {
        if (!both(s) || s.L.v > MOVE_V || s.R.v > MOVE_V) {
          this.sustain = false;
          this.hold = null;
        }
      } else if (this.hold?.kind !== 'rest' && this.held('still', still, now, STILL_MS)) {
        this.sustain = true;
        this.hold = null;
        this.emit({ kind: 'gesture', g: 'sustain', at: now });
      }
    }
    return this.drain();
  }

  /**
   * Time passing (call it a few times a second, and with every frame): lost tracking pauses after
   * `PAUSE_MS`, and a pause ends the session after `END_AWAY_MS`.
   */
  tick(now: number, fresh = true): ConductEvent[] {
    const stale = this.lastFrameAt === null || now - this.lastFrameAt > STALE_FRAME_MS;
    if (!fresh || stale) {
      if (this.lostSince === null) {
        this.lostSince = now;
        this.hold = null;
        this.crescendo = false;
        this.sustain = false;
      }
    }
    if (this.lostSince !== null && (this.st === 'playing' || this.st === 'rest') && now - this.lostSince >= PAUSE_MS) this.go('paused', 'lost', now);
    if (this.st === 'paused' && this.pausedAt !== null && now - this.pausedAt >= END_AWAY_MS) this.go('ready', 'away', now);
    return this.drain();
  }

  /** The phone stopped (Stop, the background, its seat dropped): lost at once, as far as the music goes. */
  phoneGone(now: number) {
    this.lastFrameAt = null;
    return this.tick(now, false);
  }

  /** Lost, and for how long (ms), or null. */
  lostFor(now: number): number | null {
    return this.lostSince === null ? null : now - this.lostSince;
  }

  private drain() {
    const out = this.events;
    this.events = [];
    return out;
  }
}
