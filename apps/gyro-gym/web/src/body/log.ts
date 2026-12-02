import type { BodyFrame, BodyStats } from '@stacks/native';

/** Nearest rank: a value that was really measured. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

export const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const one = (v: number | null | undefined) => (v === null || v === undefined ? '-' : v.toFixed(1));

export interface RunSetup {
  mode: 'full' | 'upper';
  outline: boolean;
  preview: 'full' | 'inset';
}

/**
 * One body-tracking run, as the page saw it: frames reaching the page (counted here, not taken
 * from the app), tracked frames, capture-to-page latency, and the app's stats (thermal path,
 * degrade level, drops). `text()` is what Copy puts on the clipboard for the issue: numbers only,
 * no phone name, no picture.
 */
export class BodyRunLog {
  private readonly start: number;
  private recent: number[] = [];
  private minutes: { frames: number; tracked: number }[] = [];
  private latencies: number[] = [];
  private thermal: { t: number; state: string }[] = [];
  private levels: { t: number; level: number }[] = [];
  private states: { t: number; state: string }[] = [];
  last: BodyStats | null = null;
  frames = 0;

  constructor(
    readonly setup: RunSetup,
    now: number,
  ) {
    this.start = now;
  }

  /** Seconds since Start. */
  elapsed(now: number) {
    return (now - this.start) / 1000;
  }

  frame(f: BodyFrame, tracked: boolean, now: number) {
    this.frames++;
    this.recent.push(now);
    const m = Math.floor(this.elapsed(now) / 60);
    while (this.minutes.length <= m) this.minutes.push({ frames: 0, tracked: 0 });
    this.minutes[m]!.frames++;
    if (tracked) this.minutes[m]!.tracked++;
    this.latencies.push(f.ms);
  }

  /** Frames that reached the page in the last second. */
  rate(now: number): number {
    this.recent = this.recent.filter((t) => now - t <= 1000);
    return this.recent.length;
  }

  stats(s: BodyStats, now: number) {
    const t = this.elapsed(now);
    if (this.thermal.at(-1)?.state !== s.thermal) this.thermal.push({ t, state: s.thermal });
    if (this.levels.at(-1)?.level !== s.level) this.levels.push({ t, level: s.level });
    if (this.states.at(-1)?.state !== s.state) this.states.push({ t, state: s.state });
    this.last = s;
  }

  get thermalPath() {
    return this.thermal;
  }

  get levelPath() {
    return this.levels;
  }

  latency() {
    return {
      p50: percentile(this.latencies, 50),
      p95: percentile(this.latencies, 95),
      n: this.latencies.length,
    };
  }

  text(now: number, app: { version: string; build: string } | null): string {
    const secs = this.elapsed(now);
    const s = this.setup;
    const lat = this.latency();
    const per = this.minutes.map((m, i) => {
      const len = Math.min(60, secs - i * 60);
      return len > 0 ? `${i}-${i + 1} min ${(m.frames / len).toFixed(1)}/s (tracked ${(m.tracked / len).toFixed(1)}/s)` : '';
    });
    const d = this.last?.drops;
    return [
      'Gyro Gym body run (stacks#179 Phase 1)',
      `App: ${app ? `DashyHQ ${app.version} (${app.build})` : 'unknown'}; mode ${s.mode}, outline ${s.outline ? 'on' : 'off'}, preview ${s.preview}`,
      `Elapsed: ${clock(secs)}; frames to the page: ${this.frames} (${secs > 0 ? (this.frames / secs).toFixed(1) : '-'}/s)`,
      `Per minute: ${per.filter(Boolean).join('; ') || '-'}`,
      `Latency, capture to page: p50 ${one(lat.p50)} ms, p95 ${one(lat.p95)} ms (${lat.n} frames)`,
      `Thermal: ${this.thermal.map((x) => `${clock(x.t)} ${x.state}`).join(', ') || '-'}`,
      `Degrade level: ${this.levels.map((x) => `${clock(x.t)} ${x.level}`).join(', ') || '-'}`,
      `State: ${this.states.map((x) => `${clock(x.t)} ${x.state}`).join(', ') || '-'}`,
      d ? `Drops (app): late ${d.late}, out of buffers ${d.outOfBuffers}, discontinuity ${d.discontinuity}, other ${d.other}, failed ${d.failed}` : 'Drops (app): -',
      this.last
        ? `Last second (app): captured ${this.last.captured}/s, processed ${this.last.processed}/s, tracked ${this.last.tracked}/s, vision p50 ${one(this.last.vision.p50)} p95 ${one(this.last.vision.p95)} ms, hz ${this.last.hz}`
        : 'Last second (app): -',
    ].join('\n');
  }
}
