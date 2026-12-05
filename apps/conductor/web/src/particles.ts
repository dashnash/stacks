/**
 * The particle field (`docs/specs/198-conductor.md`, "Particles and performance"): Canvas 2D, typed
 * arrays, prerendered glow sprites drawn with `lighter`. Each hand attracts and swirls (more when
 * faster); particles are emitted at the hands and the oldest are reused; a little drag and a curl
 * field keep it alive. The count adapts to the machine's frame time.
 */
import { percentile } from '@stacks/body-room';

export const START_COUNT = 1500;
export const MIN_COUNT = 400;
export const MAX_COUNT = 4000;
/** Frame-time rules: halve past a 20 ms p95 over 2 s; grow a quarter under 12 ms for 5 s. */
export const SLOW_MS = 20;
export const FAST_MS = 12;
export const SLOW_WINDOW_MS = 2000;
export const FAST_WINDOW_MS = 5000;

export interface Attractor {
  x: number;
  y: number;
  /** 0-1: how hard it pulls and swirls. */
  pull: number;
  /** Particles per second emitted here. */
  emit: number;
  hue: number;
}

export interface FieldParams {
  hands: Attractor[];
  /** 0-1: how widely the particles spread around the hands. */
  width: number;
  /** Particle size multiplier, 1-1.6. */
  glow: number;
  /** 0-1: overall speed. */
  speed: number;
  /** Holding still: particles slow and hang. */
  hang: boolean;
  /** 0-1: the drawing's brightness (dims when paused or lost). */
  bright: number;
  /** A hue shift for the whole field (a sweep's colour wave), degrees. */
  shift: number;
}

/** A tiny seeded random (the tests step the field deterministically). */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

export class Field {
  x: Float32Array;
  y: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  hue: Float32Array;
  age: Float32Array;
  private next = 0;
  private carry: number[] = [];
  private t = 0;
  private readonly rand: () => number;

  constructor(
    public count = START_COUNT,
    seed = 198,
  ) {
    this.rand = rng(seed);
    this.x = new Float32Array(MAX_COUNT);
    this.y = new Float32Array(MAX_COUNT);
    this.vx = new Float32Array(MAX_COUNT);
    this.vy = new Float32Array(MAX_COUNT);
    this.hue = new Float32Array(MAX_COUNT);
    this.age = new Float32Array(MAX_COUNT);
    for (let i = 0; i < MAX_COUNT; i++) {
      this.x[i] = this.rand();
      this.y[i] = this.rand();
      this.hue[i] = 220;
      this.age[i] = this.rand() * 10;
    }
  }

  resize(n: number) {
    this.count = Math.max(MIN_COUNT, Math.min(MAX_COUNT, Math.round(n)));
    if (this.next >= this.count) this.next = 0;
  }

  /** A burst outward from each hand (the crescendo, a begin). */
  burst(hands: Attractor[], strength = 0.6) {
    for (let i = 0; i < this.count; i++) {
      for (const h of hands) {
        const dx = this.x[i]! - h.x;
        const dy = this.y[i]! - h.y;
        const d = Math.hypot(dx, dy) + 0.02;
        if (d > 0.5) continue;
        this.vx[i]! += (dx / d) * strength * (0.5 - d);
        this.vy[i]! += (dy / d) * strength * (0.5 - d);
      }
    }
  }

  /** One step of `dt` seconds (clamped to 50 ms). */
  step(dtIn: number, p: FieldParams) {
    const dt = Math.min(0.05, Math.max(0, dtIn));
    this.t += dt;
    const n = this.count;
    // Emit at the hands: the oldest particles are reused.
    p.hands.forEach((h, k) => {
      this.carry[k] = (this.carry[k] ?? 0) + h.emit * dt;
      while (this.carry[k]! >= 1) {
        this.carry[k]! -= 1;
        const i = this.next;
        this.next = (this.next + 1) % n;
        const a = this.rand() * Math.PI * 2;
        const r = 0.01 + 0.03 * this.rand();
        this.x[i] = h.x + Math.cos(a) * r;
        this.y[i] = h.y + Math.sin(a) * r;
        const s = 0.05 + 0.25 * h.pull;
        this.vx[i] = Math.cos(a) * s;
        this.vy[i] = Math.sin(a) * s;
        this.hue[i] = h.hue;
        this.age[i] = 0;
      }
    });
    const drag = p.hang ? 3 : 0.9;
    const keep = Math.exp(-drag * dt);
    const reach = 0.08 + 0.3 * p.width;
    const curl = 0.04 + 0.12 * p.speed;
    for (let i = 0; i < n; i++) {
      let ax = 0;
      let ay = 0;
      const x = this.x[i]!;
      const y = this.y[i]!;
      for (const h of p.hands) {
        if (h.pull <= 0) continue;
        const dx = h.x - x;
        const dy = h.y - y;
        const d2 = dx * dx + dy * dy + reach * reach * 0.05;
        const f = (h.pull * 0.08) / d2;
        // Pull toward the hand, and swirl around it (perpendicular).
        ax += dx * f * 0.6 - dy * f * 0.8;
        ay += dy * f * 0.6 + dx * f * 0.8;
      }
      // A slow curl field, so the cloud never stops.
      ax += Math.sin(y * 9 + this.t * 0.7) * curl;
      ay += Math.cos(x * 9 - this.t * 0.6) * curl;
      let vx = (this.vx[i]! + Math.max(-4, Math.min(4, ax)) * dt) * keep;
      let vy = (this.vy[i]! + Math.max(-4, Math.min(4, ay)) * dt) * keep;
      const sp = Math.hypot(vx, vy);
      if (sp > 1.2) {
        vx *= 1.2 / sp;
        vy *= 1.2 / sp;
      }
      this.vx[i] = vx;
      this.vy[i] = vy;
      let nx = x + vx * dt;
      let ny = y + vy * dt;
      // Wrap softly at the edges.
      if (nx < -0.05) nx += 1.1;
      else if (nx > 1.05) nx -= 1.1;
      if (ny < -0.05) ny += 1.1;
      else if (ny > 1.05) ny -= 1.1;
      this.x[i] = nx;
      this.y[i] = ny;
      this.age[i]! += dt;
    }
  }

  /** Draw onto a canvas `w` × `h` pixels. Sprites are made once per hue bucket. */
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, p: FieldParams, sprites: Sprites) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(5, 6, 12, 0.32)';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    const size = Math.max(6, Math.min(w, h) / 90) * p.glow;
    for (let i = 0; i < this.count; i++) {
      const fade = Math.max(0.15, 1 - this.age[i]! / 12);
      ctx.globalAlpha = fade * p.bright;
      const s = sprites.get(this.hue[i]! + p.shift);
      if (s) ctx.drawImage(s, this.x[i]! * w - size / 2, this.y[i]! * h - size / 2, size, size);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
}

/** Glow sprites, one per 10° of hue. */
export class Sprites {
  private cache = new Map<number, HTMLCanvasElement | null>();

  get(hue: number): HTMLCanvasElement | null {
    const k = ((Math.round(hue / 10) * 10) % 360 + 360) % 360;
    if (!this.cache.has(k)) this.cache.set(k, Sprites.make(k));
    return this.cache.get(k) ?? null;
  }

  private static make(hue: number): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const g = c.getContext?.('2d');
    if (!g) return null;
    const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0, `hsla(${hue}, 90%, 75%, 0.9)`);
    grad.addColorStop(0.35, `hsla(${hue}, 85%, 55%, 0.35)`);
    grad.addColorStop(1, `hsla(${hue}, 80%, 40%, 0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 32, 32);
    return c;
  }
}

/**
 * Adapts the count to the frame time: halves (to no fewer than `MIN_COUNT`) when the p95 over 2 s
 * is past 20 ms; grows a quarter (to no more than `MAX_COUNT`) after 5 s under 12 ms.
 */
export class Adaptive {
  private times: { at: number; ms: number }[] = [];
  private fastSince: number | null = null;
  private since: number;

  constructor(
    public count = START_COUNT,
    now = 0,
  ) {
    this.since = now;
  }

  /** A frame took `ms`; returns the new count when it changes, else null. */
  frame(ms: number, now: number): number | null {
    this.times.push({ at: now, ms });
    while (this.times.length && now - this.times[0]!.at > FAST_WINDOW_MS) this.times.shift();
    const slow = this.times.filter((x) => now - x.at <= SLOW_WINDOW_MS).map((x) => x.ms);
    if (now - this.since >= SLOW_WINDOW_MS && (percentile(slow, 95) ?? 0) > SLOW_MS && this.count > MIN_COUNT) {
      return this.set(Math.max(MIN_COUNT, Math.floor(this.count / 2)), now);
    }
    const p95 = percentile(slow, 95) ?? 0;
    if (p95 < FAST_MS) {
      this.fastSince ??= now;
      if (now - this.fastSince >= FAST_WINDOW_MS && this.count < MAX_COUNT) return this.set(Math.min(MAX_COUNT, Math.round(this.count * 1.25)), now);
    } else this.fastSince = null;
    return null;
  }

  private set(n: number, now: number) {
    this.count = n;
    this.times = [];
    this.fastSince = null;
    this.since = now;
    return n;
  }

  /** Frame time p50 / p95 over the last 5 s, ms. */
  stats() {
    const v = this.times.map((x) => x.ms);
    return { p50: percentile(v, 50), p95: percentile(v, 95) };
  }
}
