import type { BodyMode } from '@stacks/native';
import { percentile } from './clock';
import type { PhoneStats } from './phone';

/** A run's telemetry summary (never joints): what an app keeps as (part of) its room's results. */
export interface RunSummary {
  seconds: number;
  mode: BodyMode;
  frames: number;
  latency: { p50: number | null; p95: number | null; max: number | null; bound: number | null };
  rate: { desktop: number | null; page: number | null };
  thermal: [number, string][];
  levels: [number, number][];
}

export const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const r1 = (v: number) => Math.round(v * 10) / 10;
const ms = (v: number | null | undefined) => (v === null || v === undefined ? '-' : `${Math.round(v)}`);

/** Latency is kept over this window for the live numbers. */
export const LIVE_WINDOW_MS = 10_000;

interface Minute {
  frames: number;
  tracked: number;
  lat: number[];
}

/**
 * One run, as the desktop saw it: frames drawn (new ones, counted here), capture-to-draw latency
 * with its bound, the phone's stats (thermal path, degrade levels, its page rate) and the setting
 * changes. `text(now, extra)` is what Copy puts on the clipboard for the issue: numbers only, no
 * phone name, no coordinates, no picture (an app adds its own lines as `extra`, after the header).
 * `summary()` is what becomes the room's results. Ported from Mirror's `web/src/log.ts`.
 */
export class RunLog {
  private readonly start: number;
  private recent: number[] = [];
  private live: { at: number; v: number }[] = [];
  private all: number[] = [];
  private minutes: Minute[] = [];
  private thermal: [number, string][] = [];
  private levels: [number, number][] = [];
  private changes: [number, string][] = [];
  private bounds: number[] = [];
  /** The phone's last stats (null until the first). */
  last: PhoneStats | null = null;
  frames = 0;

  /** `title`: the log's first line, before its elapsed time (e.g. "Mirror run log (#179 Phase 2)"). */
  constructor(
    public mode: BodyMode,
    now: number,
    private readonly title = 'Body run log',
  ) {
    this.start = now;
  }

  elapsed(now: number) {
    return Math.max(0, now - this.start) / 1000;
  }

  private minute(now: number): Minute {
    const m = Math.max(0, Math.floor(this.elapsed(now) / 60));
    while (this.minutes.length <= m) this.minutes.push({ frames: 0, tracked: 0, lat: [] });
    return this.minutes[m]!;
  }

  /** A new frame drawn: its latency (null before both clocks are set) and bound. */
  frame(latency: number | null, bound: number | null, tracked: boolean, now: number) {
    this.frames++;
    this.recent.push(now);
    const m = this.minute(now);
    m.frames++;
    if (tracked) m.tracked++;
    if (latency !== null && Number.isFinite(latency)) {
      this.live.push({ at: now, v: latency });
      this.all.push(latency);
      m.lat.push(latency);
      if (bound !== null) this.bounds.push(bound);
    }
  }

  /** New frames drawn in the last second. */
  rate(now: number): number {
    this.recent = this.recent.filter((t) => now - t <= 1000);
    return this.recent.length;
  }

  /** Capture to draw over the last 10 s. */
  latencyNow(now: number) {
    this.live = this.live.filter((x) => now - x.at <= LIVE_WINDOW_MS);
    const v = this.live.map((x) => x.v);
    return { p50: percentile(v, 50), p95: percentile(v, 95) };
  }

  /** Capture to draw since the start, and the widest bound seen (the honest one to quote). */
  latencyAll() {
    return {
      p50: percentile(this.all, 50),
      p95: percentile(this.all, 95),
      max: this.all.length ? Math.max(...this.all) : null,
      bound: this.bounds.length ? Math.max(...this.bounds) : null,
    };
  }

  stats(s: PhoneStats, now: number) {
    const t = r1(this.elapsed(now));
    if (this.thermal.at(-1)?.[1] !== s.thermal) this.thermal.push([t, s.thermal]);
    if (this.levels.at(-1)?.[1] !== s.level) this.levels.push([t, s.level]);
    this.last = s;
  }

  change(what: string, now: number) {
    this.changes.push([r1(this.elapsed(now)), what]);
  }

  summary(now: number): RunSummary {
    const all = this.latencyAll();
    const round = (v: number | null) => (v === null ? null : r1(v));
    const seconds = this.elapsed(now);
    return {
      seconds: Math.round(seconds),
      mode: this.mode,
      frames: this.frames,
      latency: { p50: round(all.p50), p95: round(all.p95), max: round(all.max), bound: round(all.bound) },
      rate: { desktop: seconds > 0 ? r1(this.frames / seconds) : null, page: this.last ? this.last.page : null },
      thermal: this.thermal.slice(0, 100),
      levels: this.levels.slice(0, 100),
    };
  }

  /** The thermal path and degrade levels so far, `[seconds, value]`. */
  path() {
    return { thermal: [...this.thermal], levels: [...this.levels] };
  }

  text(now: number, extra: readonly string[] = []): string {
    const s = this.last;
    const all = this.latencyAll();
    const lines = [
      `${this.title}: ${clock(this.elapsed(now))} since start`,
      `App: DashyHQ ${s?.app ?? '?'} · mode ${this.mode} · ${this.frames} frames drawn`,
      ...extra,
      `Capture to draw (ms; ± bound ${ms(all.bound)}): p50 ${ms(all.p50)} · p95 ${ms(all.p95)} · max ${ms(all.max)}`,
      `Frames/s: desktop ${this.summary(now).rate.desktop ?? '-'} avg · phone page ${s?.page ?? '-'} now`,
      `Phone (last stats): processed ${s?.processed ?? '-'}/s · tracked ${s?.tracked ?? '-'}/s · capture to page p50 ${ms(s?.latency.p50)} p95 ${ms(s?.latency.p95)} · Vision p50 ${ms(s?.vision.p50)} p95 ${ms(s?.vision.p95)}`,
      s ? `Drops: late ${s.drops.late} · outOfBuffers ${s.drops.outOfBuffers} · discontinuity ${s.drops.discontinuity} · other ${s.drops.other} · failed ${s.drops.failed}` : 'Drops: -',
      `Thermal: ${this.thermal.map(([t, st]) => `${clock(t)} ${st}`).join(' → ') || '-'}`,
      `Levels: ${this.levels.map(([t, l]) => `${clock(t)} ${l}`).join(' → ') || '-'}`,
      `Changes: ${this.changes.map(([t, w]) => `${clock(t)} ${w}`).join(' · ') || '-'}`,
      'Per minute: frames drawn/s · tracked/s · capture to draw p50/p95 ms',
      ...this.minutes.map((m, i) => {
        // The current minute is only as long as it has run.
        const secs = Math.max(1, Math.min(60, this.elapsed(now) - i * 60));
        return `  ${i + 1}: ${r1(m.frames / secs)} · ${r1(m.tracked / secs)} · ${ms(percentile(m.lat, 50))}/${ms(percentile(m.lat, 95))}`;
      }),
    ];
    return lines.join('\n');
  }
}
