/**
 * Conductor's lines in the run log (`docs/specs/198-conductor.md`, "Telemetry"), next to
 * body-room's `RunLog` (capture to draw, rates, heat). Numbers only: gesture to sound, the smoothing
 * lag, how often each wrist was there, gestures, pieces and sections, rests and pauses, particle
 * counts and frame times, the lag check, and the browser's audio facts. No coordinates, no body
 * measurements, no audio. It also keeps the sessions that become the room's results.
 */
import { percentile, type RunLog } from '@stacks/body-room';
import type { BodyMode } from '@stacks/native';
import type { ConductEvent } from '../../game/gestures';
import { PIECES } from '../../game/music';
import { GESTURES, type ConductResults, type GestureKind, type Session } from '../../game/protocol';
import type { AudioFacts } from './audio';

/** Over this p95 (ms) the desktop warns, and the log notes it. */
export const LAG_WARN_MS = 250;
const LIVE_MS = 10_000;
/** The event lines kept for Copy (the newest). */
const MAX_LINES = 400;

const ms = (v: number | null | undefined) => (v === null || v === undefined ? '-' : `${Math.round(v)}`);
const s1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1);
const zero = (): Record<GestureKind, number> => Object.fromEntries(GESTURES.map((g) => [g, 0])) as Record<GestureKind, number>;

interface Presence {
  frames: number;
  present: number;
  longestGapMs: number;
}

export class ConductLog {
  private sound: { at: number; v: number }[] = [];
  private soundAll: number[] = [];
  private lag: number[] = [];
  private presence: { L: Presence; R: Presence } = { L: { frames: 0, present: 0, longestGapMs: 0 }, R: { frames: 0, present: 0, longestGapMs: 0 } };
  private lines: [number, string][] = [];
  private particleMin = Infinity;
  private particleMax = 0;
  private over = { screen: false, sound: false };
  private sessions: Session[] = [];
  private cur: (Session & { startedAt: number; piecesSeen: Set<number> }) | null = null;
  audio: AudioFacts | null = null;
  private audioStates: string[] = [];

  constructor(
    private readonly start: number,
    public mode: BodyMode,
  ) {}

  private t(now: number) {
    return s1(Math.max(0, now - this.start) / 1000);
  }

  private line(now: number, what: string) {
    this.lines.push([now, what]);
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);
  }

  /** The browser's audio facts (once the context runs, and on each state change). */
  audioFacts(f: AudioFacts, now: number) {
    const first = !this.audio;
    this.audio = f;
    if (first || this.audioStates.at(-1) !== f.state) {
      this.audioStates.push(f.state);
      this.line(now, `sound ${f.state}`);
    }
  }

  /** A frame's gesture-to-sound latency (null before the clocks are set) and the smoothing lag. */
  frame(soundMs: number | null, lagMs: number, L: { present: boolean; missingMs: number }, R: { present: boolean; missingMs: number }, now: number) {
    if (soundMs !== null && Number.isFinite(soundMs)) {
      this.sound.push({ at: now, v: soundMs });
      this.soundAll.push(soundMs);
    }
    if (Number.isFinite(lagMs)) this.lag.push(lagMs);
    for (const [k, h] of [
      ['L', L],
      ['R', R],
    ] as const) {
      const p = this.presence[k];
      p.frames++;
      if (h.missingMs === 0) p.present++;
      else if (Number.isFinite(h.missingMs)) p.longestGapMs = Math.max(p.longestGapMs, h.missingMs);
    }
  }

  soundNow(now: number) {
    this.sound = this.sound.filter((x) => now - x.at <= LIVE_MS);
    const v = this.sound.map((x) => x.v);
    return { p50: percentile(v, 50), p95: percentile(v, 95) };
  }

  soundAllStats() {
    return { p50: percentile(this.soundAll, 50), p95: percentile(this.soundAll, 95), max: this.soundAll.length ? Math.max(...this.soundAll) : null };
  }

  /** The lag check: notes when either p95 goes over `LAG_WARN_MS`, and when it comes back. */
  checkLag(which: 'screen' | 'sound', p95: number | null, now: number) {
    const over = p95 !== null && p95 > LAG_WARN_MS;
    if (over !== this.over[which]) {
      this.over[which] = over;
      this.line(now, over ? `${which} lag p95 ${ms(p95)} ms over ${LAG_WARN_MS}` : `${which} lag back under ${LAG_WARN_MS} ms`);
    }
    return over;
  }

  particles(n: number, now: number, why?: string) {
    this.particleMin = Math.min(this.particleMin, n);
    this.particleMax = Math.max(this.particleMax, n);
    this.line(now, `particles ${n}${why ? ` (${why})` : ''}`);
  }

  /** The music's events: gestures, states, sections, pieces. */
  events(es: ConductEvent[], now: number) {
    for (const e of es) {
      if (e.kind === 'gesture') {
        this.line(now, `gesture ${e.g}${e.dir ? (e.dir > 0 ? ' →' : ' ←') : ''}`);
        if (this.cur) this.cur.gestures[e.g]++;
        else if (e.g === 'begin') this.open(now, 'begin');
      } else if (e.kind === 'state') {
        this.line(now, `${e.from} → ${e.to} (${e.cause})`);
        if (e.to === 'playing' && !this.cur) this.open(now, e.cause === 'gesture' ? 'begin' : null);
        if (e.to === 'paused' && this.cur) this.cur.pauses++;
        if (e.to === 'ready') this.close(now);
      } else if (e.kind === 'section') {
        this.line(now, `section ${e.sec + 1}`);
        if (this.cur) this.cur.sections++;
      } else if (e.kind === 'piece') {
        this.line(now, `piece ${PIECES[e.piece]!.name}`);
        if (this.cur) this.cur.piecesSeen.add(e.piece);
      }
    }
  }

  /** The piece being played when a session opens. */
  piece = 0;

  /** A new run while the music is under way: open a session for it (no gesture started it). */
  carryOn(now: number) {
    if (!this.cur) this.open(now, null);
  }

  private open(now: number, first: GestureKind | null) {
    const gestures = zero();
    if (first) gestures[first]++;
    this.cur = { mode: this.mode, seconds: 0, pieces: 1, sections: 1, gestures, pauses: 0, startedAt: now, piecesSeen: new Set([this.piece]) };
  }

  /** The session ends (60 s away, End, or a new run). */
  close(now: number) {
    if (!this.cur) return;
    const { startedAt, piecesSeen, ...s } = this.cur;
    this.sessions.push({ ...s, seconds: Math.round((now - startedAt) / 100) / 10, pieces: piecesSeen.size });
    this.cur = null;
  }

  private allSessions(now: number): Session[] {
    if (!this.cur) return this.sessions;
    const { startedAt, piecesSeen, ...s } = this.cur;
    return [...this.sessions, { ...s, seconds: Math.round((now - startedAt) / 100) / 10, pieces: piecesSeen.size }];
  }

  results(now: number, run: RunLog | null): ConductResults {
    const a = this.soundAllStats();
    return {
      sessions: this.allSessions(now).slice(-50),
      sound: { p50: a.p50, p95: a.p95, max: a.max, base: this.audio?.base ?? null, output: this.audio?.output ?? null },
      particles: { min: Number.isFinite(this.particleMin) ? this.particleMin : 0, max: this.particleMax },
      telemetry: run ? run.summary(now) : null,
    };
  }

  /** The app's summary lines for Copy, after body-room's header. */
  text(now: number, frameTime: { p50: number | null; p95: number | null }): string[] {
    const a = this.soundAllStats();
    const lag = { p50: percentile(this.lag, 50), p95: percentile(this.lag, 95) };
    const f = this.audio;
    const pct = (p: Presence) => (p.frames ? `${Math.round((100 * p.present) / p.frames)}%` : '-');
    const out = [
      `Sound: ${f ? `${f.sampleRate} Hz · base ${ms(f.base === null ? null : f.base * 1000)} ms · output ${f.output === null ? 'not reported: the figure leaves out the sound device' : `${ms(f.output * 1000)} ms`}` : 'not started'}${this.audioStates.length ? ` · states ${this.audioStates.join(', ')}` : ''}`,
      `Gesture to sound: p50 ${ms(a.p50)} · p95 ${ms(a.p95)} · max ${ms(a.max)} ms (capture to audible; the clock bound is the screen's)`,
      `Smoothing lag: p50 ${ms(lag.p50)} · p95 ${ms(lag.p95)} ms`,
      `Wrists present: left ${pct(this.presence.L)} (longest gap ${ms(this.presence.L.longestGapMs)} ms) · right ${pct(this.presence.R)} (longest gap ${ms(this.presence.R.longestGapMs)} ms)`,
      `Frame time: p50 ${ms(frameTime.p50)} · p95 ${ms(frameTime.p95)} ms · particles ${Number.isFinite(this.particleMin) ? `${this.particleMin}-${this.particleMax}` : '-'}`,
    ];
    const sessions = this.allSessions(now);
    sessions.forEach((s, i) => {
      out.push(
        `Session ${i + 1}: ${s.mode === 'full' ? 'standing' : 'seated'} · ${s.seconds} s · ${s.pieces} piece(s) · ${s.sections} section(s) · ${s.pauses} pause(s) · ${GESTURES.map((g) => `${g} ${s.gestures[g]}`).join(', ')}`,
      );
    });
    return out;
  }

  /** The event lines (gestures, states, sections, particle changes, the lag check), oldest first. */
  eventLines(): string[] {
    return ['Events:', ...this.lines.map(([at, what]) => `  ${this.t(at)} s  ${what}`)];
  }

  /** Copy's whole text: body-room's run log with these lines after its header, then the events. */
  copyText(now: number, run: RunLog | null, frameTime: { p50: number | null; p95: number | null }): string {
    const mine = this.text(now, frameTime);
    return [run ? run.text(now, mine) : ['Conductor run log (#198): the phone has not tracked yet', ...mine].join('\n'), ...this.eventLines()].join('\n');
  }
}
