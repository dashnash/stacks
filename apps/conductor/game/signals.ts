/**
 * Joints to signals (`docs/specs/198-conductor.md`, "Signals from joints"). Everything is measured on
 * the frame as sent (unmirrored), in pixels, then in **body units** (`u`, the shoulder width) from
 * the shoulders' midpoint, up positive, so size and distance don't matter. `x` is given the way the
 * desktop shows it (mirrored): negative is the screen's left, where the player's own left hand is.
 * Speeds come from capture times, so network jitter isn't movement. Missing wrists are held for
 * `HOLD_MS` (one-in-three drops) and then marked absent; nothing is ever invented or drawn for them.
 */
import type { BodyFrame, BodyMode } from '@stacks/native';

/** A wrist missing for up to this long keeps its last value (about 4 frames at 30/s). */
export const HOLD_MS = 150;
/** The body unit's smoothing time constant, and its clamp in pixels. */
export const UNIT_TAU_S = 2;
export const UNIT_MIN_PX = 40;
export const UNIT_MAX_PX = 400;
/** A gap longer than this restarts the filters (a new stream, a long stall). */
const RESTART_GAP_S = 1;

/**
 * The 1€ filter (Casiez, Roussel and Vogel, CHI 2012): a low-pass whose cutoff rises with speed, so
 * it smooths a still hand and barely lags a fast one. Time in seconds; `x` in body units.
 */
export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private t = 0;
  /** The cutoff used for the last value, Hz. */
  cutoff: number;

  constructor(
    readonly minCutoff = 1.5,
    readonly beta = 2,
    readonly dCutoff = 1,
  ) {
    this.cutoff = minCutoff;
  }

  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(x: number, t: number): number {
    if (this.x === null || t - this.t > RESTART_GAP_S) {
      this.x = x;
      this.dx = 0;
      this.t = t;
      this.cutoff = this.minCutoff;
      return x;
    }
    const dt = Math.max(1e-3, t - this.t);
    this.t = t;
    const rawDx = (x - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (rawDx - this.dx);
    this.cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(this.cutoff, dt) * (x - this.x);
    return this.x;
  }

  /** The filter's lag at its current cutoff, ms: 1 / (2π · cutoff). */
  get lagMs() {
    return 1000 / (2 * Math.PI * this.cutoff);
  }

  reset() {
    this.x = null;
  }
}

export interface Hand {
  /** Seen now, or missing for at most `HOLD_MS` (the value is then held). */
  present: boolean;
  /** Ever seen since the stream started (false: x and h mean nothing yet). */
  known: boolean;
  /** Mirrored x (negative: the screen's left) and height (up positive), body units from the shoulders' midpoint. */
  x: number;
  h: number;
  /** Speed, body units per second (decays to 0 while held). */
  v: number;
  /** How long it has been missing, ms (0 when seen). */
  missingMs: number;
}

export interface Signals {
  /** Capture time, ms (the server's clock). */
  tc: number;
  /** Both shoulders present and somebody in view. */
  seen: boolean;
  people: number;
  /** The body unit, pixels, and the shoulders' midpoint (pixels, unmirrored): for drawing the arms the same way. */
  u: number;
  origin: { x: number; y: number };
  L: Hand;
  R: Hand;
  /** |xL − xR|, body units (the last known while a hand is missing). */
  spread: number;
  /** The mean height of the hands present (or held). */
  meanH: number;
  /** vL + vR, smoothed (time constant 0.5 s). */
  energy: number;
  /** Standing only: the hips' sideways speed, smoothed over about 1 s (0 seated). */
  sway: number;
  /** The smoothing lag now, ms (the faster hand's filter). */
  lagMs: number;
  /** A raised hand is at (or past) the top of the picture: the framing check. */
  topOut: boolean;
}

type Px = { x: number; y: number };

const ema = (old: number, v: number, dt: number, tau: number) => old + (v - old) * (1 - Math.exp(-dt / tau));

class HandTrack {
  private fx = new OneEuro();
  private fh = new OneEuro();
  private lastSeen: number | null = null;
  private prev: { x: number; h: number; t: number } | null = null;
  hand: Hand = { present: false, known: false, x: 0, h: 0, v: 0, missingMs: Infinity };

  update(w: Px | undefined, origin: Px, u: number, tc: number, dt: number) {
    const ts = tc / 1000;
    if (w) {
      const back = this.lastSeen === null || tc - this.lastSeen > HOLD_MS;
      if (back) {
        // Back after a real gap: start where the hand is, with no glide from where it was.
        this.fx.reset();
        this.fh.reset();
        this.prev = null;
      }
      this.lastSeen = tc;
      const x = this.fx.filter(-(w.x - origin.x) / u, ts);
      const h = this.fh.filter((origin.y - w.y) / u, ts);
      let v = this.hand.v;
      if (this.prev && ts > this.prev.t) v = ema(v, Math.hypot(x - this.prev.x, h - this.prev.h) / (ts - this.prev.t), ts - this.prev.t, 0.06);
      else if (back) v = 0;
      this.prev = { x, h, t: ts };
      this.hand = { present: true, known: true, x, h, v, missingMs: 0 };
    } else {
      const missingMs = this.lastSeen === null ? Infinity : tc - this.lastSeen;
      this.hand = { ...this.hand, present: missingMs <= HOLD_MS, v: this.hand.v * Math.exp(-dt / 0.1), missingMs };
    }
  }

  get lagMs() {
    return Math.min(this.fx.lagMs, this.fh.lagMs);
  }
}

/**
 * One stream's signals. Feed it every new frame with its capture time (`tc`, ms); it keeps the body
 * unit, the hands' filters and the hold.
 */
export class SignalTracker {
  private u: number | null = null;
  private origin: Px = { x: 360, y: 400 };
  private lastTc: number | null = null;
  private L = new HandTrack();
  private R = new HandTrack();
  private spread = 1;
  private energy = 0;
  private sway = 0;
  private rootPrev: { x: number; t: number } | null = null;

  constructor(public mode: BodyMode) {}

  update(frame: BodyFrame, tc: number): Signals {
    const dt = this.lastTc === null ? 0 : Math.max(0, tc - this.lastTc) / 1000;
    this.lastTc = tc;
    const { w: W, h: H } = frame.size;
    const px = (name: keyof BodyFrame['joints']): Px | undefined => {
      const p = frame.joints[name];
      return p ? { x: p.x * W, y: p.y * H } : undefined;
    };
    const ls = px('leftShoulder');
    const rs = px('rightShoulder');
    const seen = !!ls && !!rs && frame.people >= 1;
    if (ls && rs) {
      const raw = Math.min(UNIT_MAX_PX, Math.max(UNIT_MIN_PX, Math.hypot(ls.x - rs.x, ls.y - rs.y)));
      this.u = this.u === null || dt > RESTART_GAP_S ? raw : ema(this.u, raw, dt, UNIT_TAU_S);
      this.origin = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
    }
    const u = this.u ?? 150;
    const lw = seen ? px('leftWrist') : undefined;
    const rw = seen ? px('rightWrist') : undefined;
    this.L.update(lw, this.origin, u, tc, dt);
    this.R.update(rw, this.origin, u, tc, dt);
    const L = this.L.hand;
    const R = this.R.hand;
    if (L.present && R.present) this.spread = Math.abs(L.x - R.x);
    const hs = [L, R].filter((h) => h.present).map((h) => h.h);
    const meanH = hs.length ? hs.reduce((a, b) => a + b, 0) / hs.length : -1.5;
    this.energy = ema(this.energy, L.v + R.v, dt, 0.5);

    if (this.mode === 'full') {
      const root = seen ? px('root') : undefined;
      if (root && this.rootPrev && tc / 1000 > this.rootPrev.t) {
        const v = Math.abs(root.x - this.rootPrev.x) / u / (tc / 1000 - this.rootPrev.t);
        this.sway = ema(this.sway, Math.min(v, 5), dt, 1);
      } else this.sway = ema(this.sway, 0, dt, 1);
      this.rootPrev = root ? { x: root.x, t: tc / 1000 } : null;
    } else this.sway = 0;

    // Framing: a raised wrist within 3% of the top edge, or gone while its elbow is above the shoulders.
    const top = H * 0.03;
    const raisedGone = (w: Px | undefined, e: Px | undefined) => (w ? w.y <= top : !!e && e.y < this.origin.y);
    const topOut = seen && (raisedGone(lw, px('leftElbow')) || raisedGone(rw, px('rightElbow')));

    return {
      tc,
      seen,
      people: frame.people,
      u,
      origin: { ...this.origin },
      L,
      R,
      spread: this.spread,
      meanH,
      energy: this.energy,
      sway: this.sway,
      lagMs: Math.min(this.L.lagMs, this.R.lagMs),
      topOut,
    };
  }
}
