/**
 * The host's end of one phone's local link (#177, docs/specs/177-bluetooth-controllers.md),
 * whatever carries the frames: Web Bluetooth (`BleHost`), the demo's pretend radio, or a test's
 * throttled pipe. It speaks the wire in `@stacks/native` (`ble-wire`): reassembles frames, answers
 * the phone's `hello` through `RoomServer.admit`, caps and paces what goes back, keeps the link alive
 * and turns pauses and drops into the seat's 20 s grace.
 *
 * One `LocalLinkHost` per phone for the whole game: each (re)connection is `attach()`ed to it, and
 * the phone comes back with its resume token.
 */
import {
  encodeText,
  FrameReader,
  KEEPALIVE_MS,
  Outbox,
  readControl,
  SILENCE_MS,
  type BleChannel,
  type BleControl,
} from '@stacks/native';
import type { GamePlayer, PlayerConnection, PlayerLink } from './game';
import { CLIENT_MESSAGE_MAX_BYTES } from './protocol';
import type { AdmitResult, LinkHello } from './room-server';

/** After a `busy` or `error` refusal, the hello is tried again after this long. */
const TRANSIENT_RETRY_MS = 2000;

/** Snapshots per second to a phone on a local link, unless the host says otherwise (D3). */
export const DEFAULT_LOCAL_SNAPSHOT_HZ = 15;
/** How long a refused phone gets to hear why before the link closes. */
const REFUSE_LINGER_MS = 300;
/** The largest event sent to a Bluetooth phone (a quarter of the link's 64 KB queue). */
export const LOCAL_EVENT_MAX_BYTES = 16_000;
/** A phone that hasn't said hello by then (it has no ticket: offline, the last one refused) is hung up. */
export const HELLO_WAIT_MS = 10_000;

/** Where a phone stands. */
export type LocalLinkStatus = 'connecting' | 'live' | 'paused' | 'away' | 'refused' | 'closed';

/** Once a second, per phone. */
export interface LocalLinkStats {
  /** Inputs that arrived in the last second. */
  inputsPerSec: number;
  /** Snapshots sent in the last second. */
  snapshotsPerSec: number;
  /** Snapshots replaced before they went out, since the game started (the link was full). */
  dropped: number;
  /** The largest frame each way, header included. */
  mtu: number;
  /** Frame bytes in the last second, each way. */
  upBytesPerSec: number;
  downBytesPerSec: number;
}

export interface LocalLinkHostOptions {
  /** `RoomServer.admit` (or a test's stand-in, which may answer at once). */
  admit(hello: LinkHello, link: PlayerLink): Promise<AdmitResult> | AdmitResult;
  /** `RoomServer.forgetLink`: a link closed. */
  forget?(seat: string, link: PlayerLink): void;
  /** Snapshots per second to this phone. Default 15. */
  snapshotHz?: number;
  /** Milliseconds. Default `Date.now`. */
  now?: () => number;
  /** Run `fn` after `ms` (a refusal's linger, letting "bye" out). Default `setTimeout`; tests pass their clock's. */
  later?: (ms: number, fn: () => void) => void;
  /** Something changed: status, player, stats. */
  onChange?(): void;
  /** Frames are waiting: send them (`nextFrame`) as the link takes them. */
  onReady?(): void;
  log?: (message: string, detail?: unknown) => void;
}

/** One connection's state: everything here starts again on reconnect. */
interface Attached {
  frameBytes: number;
  close(): void;
  reader: FrameReader;
  outbox: Outbox;
  link: PlayerLink | null;
  connection: PlayerConnection | null;
  admitting: boolean;
  /** `{ pause: true }` came while a hello was being admitted: apply it once seated. */
  pauseAsked: boolean;
  lastSent: number;
  lastHeard: number;
  /** When the next snapshot may go (the cap's schedule). */
  nextState: number;
  /** The phone must say hello by then (Infinity once it has). */
  helloBy: number;
  /** Saying goodbye (bye after the events, then close). */
  closing: boolean;
  /** "game over" went out on this link. */
  saidOver: boolean;
  gone: boolean;
}

export class LocalLinkHost {
  status: LocalLinkStatus = 'connecting';
  /** The seat, once admitted. */
  player: GamePlayer | null = null;
  /** Why it was refused, when `refused`. */
  refusal: string | null = null;
  stats: LocalLinkStats = { inputsPerSec: 0, snapshotsPerSec: 0, dropped: 0, mtu: 0, upBytesPerSec: 0, downBytesPerSec: 0 };
  private current: Attached | null = null;
  private resume: string | null = null;
  private counts = { inputs: 0, snapshots: 0, up: 0, down: 0 };
  private droppedBefore = 0;
  private statsAt: number;
  private readonly now: () => number;
  private readonly later: (ms: number, fn: () => void) => void;
  private readonly log: (message: string, detail?: unknown) => void;

  constructor(private readonly opts: LocalLinkHostOptions) {
    this.now = opts.now ?? Date.now;
    this.later = opts.later ?? ((ms, fn) => void setTimeout(fn, ms));
    this.log = opts.log ?? (() => undefined);
    this.statsAt = this.now();
  }

  /**
   * A connection to the phone is up and subscribed. `frameBytes` is the largest frame either way;
   * `close` drops the connection. Feed it frames with `onFrame`; call `detach` if it drops.
   */
  attach(frameBytes: number, close: () => void): void {
    this.detach('replaced');
    const now = this.now();
    const a: Attached = {
      frameBytes,
      close,
      outbox: new Outbox(frameBytes),
      reader: null as unknown as FrameReader,
      link: null,
      connection: null,
      admitting: false,
      pauseAsked: false,
      lastSent: now,
      lastHeard: now,
      nextState: -Infinity,
      helloBy: now + HELLO_WAIT_MS,
      closing: false,
      saidOver: false,
      gone: false,
    };
    a.reader = new FrameReader({
      onMessage: (ch, text) => this.onMessage(a, ch, text),
      onBroken: (why) => {
        this.log(`local link broken: ${why}`);
        this.drop(a, 'broken');
      },
      // Over the limit is ignored, as GameHost ignores it from WebRTC; the link carries on.
      maxMessageBytes: CLIENT_MESSAGE_MAX_BYTES,
      onOversize: (ch, bytes) => this.log(`ignored a ${ch} message of ${bytes}+ bytes`),
    });
    this.current = a;
    this.stats = { ...this.stats, mtu: frameBytes };
    if (this.status !== 'refused' && this.status !== 'closed') this.setStatus(this.player ? 'away' : 'connecting');
  }

  /** A frame from the phone. */
  onFrame(frame: Uint8Array): void {
    const a = this.current;
    if (!a || a.gone) return;
    a.lastHeard = this.now();
    this.counts.up += frame.length;
    a.reader.push(frame);
  }

  /** The next frame for the phone, or null. Call while the link has room (after `onReady`). */
  nextFrame(): Uint8Array | null {
    const a = this.current;
    // Only control (keepalives) while a hello is being admitted: the room says `welcome` as it
    // seats the phone, and the resume token (queued once admit answers) must go first.
    if (!a || a.gone) return null;
    const frame = a.outbox.next(a.admitting);
    if (frame) {
      a.lastSent = this.now();
      this.counts.down += frame.length;
    }
    return frame;
  }

  /** Anything waiting to go to the phone? */
  get pending(): boolean {
    return !!this.current && !this.current.gone && this.current.outbox.pending;
  }

  /** The connection dropped (out of range, Bluetooth off, the phone closed it). The seat's grace starts. */
  detach(reason: string): void {
    const a = this.current;
    if (!a || a.gone) return;
    a.gone = true;
    this.current = null;
    this.droppedBefore += a.outbox.dropped;
    a.connection?.dropped();
    if (a.link && this.player) this.opts.forget?.(this.player.id, a.link);
    this.log(`local link detached: ${reason}`);
    if (this.status === 'live' || this.status === 'paused') this.setStatus('away');
  }

  /** Turn the phone away on the transport's say (`link`: too small): detached, so nothing that comes later seats it. */
  refuse(reason: string): void {
    this.detach(reason);
    this.refusal = reason;
    this.setStatus('refused');
  }

  /** The link is open now (the phone can only talk once subscribed): its silence counts from here. */
  heardNow(): void {
    const a = this.current;
    if (a && !a.gone) {
      a.lastHeard = this.now();
      if (a.helloBy !== Infinity) a.helloBy = a.lastHeard + HELLO_WAIT_MS;
    }
  }

  /** The link's frame size changed (learnt after attaching). */
  setFrameBytes(frameBytes: number): void {
    const a = this.current;
    if (!a || a.gone) return;
    a.frameBytes = frameBytes;
    a.outbox.setFrameBytes(frameBytes);
    this.stats = { ...this.stats, mtu: a.outbox.maxFrameBytes };
    this.opts.onChange?.();
  }

  /** Call a few times a second: keepalive, silence, stats. */
  tick(): void {
    const now = this.now();
    const a = this.current;
    if (a && !a.gone) {
      if (now - a.lastHeard > SILENCE_MS) {
        this.log('local link silent');
        this.drop(a, 'silent');
      } else if (now > a.helloBy) {
        this.log('local link: no hello');
        if (this.resume) {
          // It holds a seat (its page asleep in the background, say): not final, within its grace.
          this.drop(a, 'no hello');
        } else {
          // Never seated: final (no reconnecting every 10 s); added again once it can say hello.
          this.refusal = 'hello';
          this.setStatus('refused');
          this.drop(a, 'no hello');
        }
      } else if (now - a.lastSent >= KEEPALIVE_MS && (!a.outbox.pending || a.admitting)) this.control(a, { k: 1 });
    }
    if (now - this.statsAt >= 1000) {
      const secs = (now - this.statsAt) / 1000;
      const dropped = this.droppedBefore + (a?.outbox.dropped ?? 0);
      this.stats = {
        inputsPerSec: Math.round(this.counts.inputs / secs),
        snapshotsPerSec: Math.round(this.counts.snapshots / secs),
        dropped,
        mtu: a?.frameBytes ?? this.stats.mtu,
        upBytesPerSec: Math.round(this.counts.up / secs),
        downBytesPerSec: Math.round(this.counts.down / secs),
      };
      this.counts = { inputs: 0, snapshots: 0, up: 0, down: 0 };
      this.statsAt = now;
      this.opts.onChange?.();
    }
  }

  /** Done with this phone: say goodbye and close. */
  close(): void {
    const a = this.current;
    if (a && !a.gone) this.goodbye(a);
    this.setStatus('closed');
  }

  // --- messages ---------------------------------------------------------------------------------------

  private onMessage(a: Attached, ch: BleChannel, text: string): void {
    if (ch === 'state') {
      if (!a.connection) return;
      this.counts.inputs++;
      a.connection.input(text);
      return;
    }
    if (ch === 'event') {
      a.connection?.message(text);
      return;
    }
    const c = readControl(text);
    if (!c) return;
    if ('hello' in c) this.hello(a, c.hello);
    else if ('pause' in c) this.pause(a, c.pause === true);
    else if ('bye' in c) this.drop(a, 'bye');
    else if ('refused' in c && c.refused === 'busy') {
      // The phone is playing on another computer: say so, and don't keep reconnecting.
      this.refusal = 'busy';
      this.setStatus('refused');
      this.drop(a, 'busy');
    }
  }

  private hello(a: Attached, hello: unknown): void {
    if (a.admitting || a.connection || !hello || typeof hello !== 'object') return;
    const h = hello as { ticket?: unknown; resume?: unknown };
    const msg: LinkHello | null = typeof h.resume === 'string' ? { resume: h.resume } : typeof h.ticket === 'string' ? { ticket: h.ticket } : null;
    if (!msg) return;
    a.helloBy = Infinity;
    a.admitting = true;
    // Coming back from a pause keeps the same link, so the room doesn't close it as replaced.
    const link = a.link ?? this.playerLink(a);
    let answer: Promise<AdmitResult> | AdmitResult;
    try {
      answer = this.opts.admit(msg, link);
    } catch (err) {
      this.log('admit failed', err);
      answer = { refused: 'error' };
    }
    if (answer instanceof Promise)
      answer.then(
        (result) => this.admitted(a, link, result, msg),
        (err) => {
          this.log('admit failed', err);
          this.admitted(a, link, { refused: 'error' }, msg);
        },
      );
    else this.admitted(a, link, answer, msg);
  }

  private admitted(a: Attached, link: PlayerLink, result: AdmitResult, msg?: LinkHello): void {
    a.admitting = false;
    // Gone, or closed meanwhile (the room is over): don't seat it.
    if (a.gone || this.status === 'closed') {
      if ('connection' in result) result.connection.dropped();
      return;
    }
    if ('refused' in result) {
      // A seat let go (lost, or a new host): the resume is no good. Not final: the phone hears
      // `ticket`, forgets it and says hello again with its join ticket, on this connection.
      if (msg && 'resume' in msg && result.refused === 'ticket') {
        this.resume = null;
        this.player = null;
        this.setStatus('connecting');
        // Its ticket hello comes next, unless it went to the background meanwhile (then, once back).
        a.helloBy = a.pauseAsked ? Infinity : this.now() + HELLO_WAIT_MS;
        this.control(a, { refused: 'ticket' });
        return;
      }
      // Busy (rate limits) or a fault: try again shortly, as a WebRTC client would. The seat is still held.
      if (msg && (result.refused === 'busy' || result.refused === 'error')) {
        this.log(`admit ${result.refused}: trying again`);
        this.later(TRANSIENT_RETRY_MS, () => {
          if (this.current === a && !a.gone && !a.connection) this.hello(a, msg);
        });
        return;
      }
      this.refusal = result.refused;
      this.setStatus('refused');
      // Forged tickets get no answer, as a forged WebRTC offer gets none.
      if (result.refused !== 'forged') this.control(a, { refused: result.refused });
      this.later(REFUSE_LINGER_MS, () => this.drop(a, 'refused'));
      return;
    }
    a.link = link;
    a.connection = result.connection;
    this.player = result.player;
    this.resume = result.resume;
    this.refusal = null;
    // Control frames go ahead of events, so the phone has its resume token before `welcome`.
    this.control(a, { resume: result.resume });
    if (a.pauseAsked) {
      // It went to the background while being seated: the grace starts now.
      a.pauseAsked = false;
      a.connection.dropped();
      a.connection = null;
      this.setStatus('paused');
      return;
    }
    this.setStatus('live');
  }

  /** The app went to the background (or came back) and said so: the seat's grace runs meanwhile. */
  private pause(a: Attached, paused: boolean): void {
    if (a.admitting) {
      a.pauseAsked = paused;
      return;
    }
    if (paused) {
      // Not seated yet (between admit tries, or before the ticket hello): applied once it is.
      if (!a.connection) {
        a.pauseAsked = true;
        // Its page is asleep: no hello is coming until it is back, so the wait stops for now.
        if (a.helloBy !== Infinity && !a.admitting) a.helloBy = Infinity;
        return;
      }
      a.connection.dropped();
      a.connection = null;
      this.setStatus('paused');
      return;
    }
    a.pauseAsked = false;
    // Back before it said hello: the wait starts again.
    if (!a.connection && !a.admitting && !a.link && a.helloBy === Infinity) a.helloBy = this.now() + HELLO_WAIT_MS;
    if (a.connection || a.admitting || !this.resume) return;
    // Back: take the seat again on this same connection (the phone gets `welcome` with rejoined).
    this.hello(a, { resume: this.resume });
  }

  /** What the game sees for this phone's connection. */
  private playerLink(a: Attached): PlayerLink {
    const minGap = 1000 / Math.max(1, this.opts.snapshotHz ?? DEFAULT_LOCAL_SNAPSHOT_HZ);
    return {
      state: (json) => {
        if (a.gone || !a.connection) return;
        const now = this.now();
        // Due times, not gaps since the last send: at a 20 Hz tick a 15/s cap then sends 3 of every 4
        // (a gap rule would send every other one: 10/s). A millisecond of slack for ticks landing early.
        if (now < a.nextState - 1) return;
        a.nextState = Math.max(a.nextState + minGap, now - minGap / 2);
        this.counts.snapshots++;
        a.outbox.setState(json);
        this.opts.onReady?.();
      },
      event: (json) => {
        if (a.gone) return;
        const over = json.startsWith('{"over"');
        // Over LOCAL_EVENT_MAX_BYTES it isn't sent (logged), and the link stays: that leaves room in
        // the 64 KB queue for the rest, "game over" too (WebRTC carries it; keep events small).
        const bytes = encodeText(json).length;
        if (bytes > LOCAL_EVENT_MAX_BYTES) {
          this.log(`an event of ${bytes} bytes is too large for a Bluetooth phone: not sent`);
          if (!over) return;
          // "game over" still goes, without its results (the phone's page can fetch those).
          let reason = 'ended';
          try {
            reason = String((JSON.parse(json) as { over: { reason?: unknown } }).over.reason ?? 'ended');
          } catch {
            // keep 'ended'
          }
          json = JSON.stringify({ over: { reason } });
        }
        if (!a.outbox.push('event', json)) {
          this.log('local link backed up');
          return this.drop(a, 'backed up');
        }
        if (over) a.saidOver = true;
        this.opts.onReady?.();
      },
      close: () => {
        if (a.gone) return;
        // The room let this seat go (it sent "game over" first), or another connection took it over:
        // then the phone hears that, rather than a bare goodbye it would take for "away".
        if (this.status !== 'refused') this.setStatus('closed');
        if (!a.saidOver && this.status !== 'refused') {
          a.saidOver = true;
          a.outbox.push('event', JSON.stringify({ over: { reason: 'replaced' } }));
        }
        this.goodbye(a);
      },
    };
  }

  private control(a: Attached, msg: BleControl): void {
    if (a.gone) return;
    if (!a.outbox.push('control', JSON.stringify(msg))) return this.drop(a, 'backed up');
    this.opts.onReady?.();
  }

  /**
   * "bye" after the events still queued (control goes first, so it would overtake a game over that
   * is several frames long), then a moment for the frames to go, then close.
   */
  private goodbye(a: Attached): void {
    if (a.closing) return;
    a.closing = true;
    const started = this.now();
    const wait = () => {
      if (a.gone) return;
      if (a.outbox.eventsPending && this.now() - started < 500) return this.later(20, wait);
      this.control(a, { bye: true });
      this.flushThenClose(a);
    };
    wait();
  }

  /** Give queued frames a moment to go (bye), then close: a little after, for the frame being written. */
  private flushThenClose(a: Attached): void {
    const started = this.now();
    const wait = () => {
      if (a.gone) return;
      if (a.outbox.pending && this.now() - started < 500) return this.later(20, wait);
      this.later(100, () => this.drop(a, 'closed'));
    };
    wait();
  }

  private drop(a: Attached, reason: string): void {
    if (a.gone) return;
    this.detach(reason);
    try {
      a.close();
    } catch (err) {
      this.log('local link not closed', err);
    }
  }

  private setStatus(status: LocalLinkStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.opts.onChange?.();
  }
}
