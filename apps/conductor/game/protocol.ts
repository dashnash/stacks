/**
 * What travels between the desktop (`screen`), the phone (`phone`) and the room's server
 * (`docs/specs/198-conductor.md`, "The wire"). The phone's frames, statuses, stats and pings are
 * `@stacks/body-room`'s; this file adds Conductor's state and results. The room only relays: the
 * desktop turns frames into signals, gestures, particles and sound.
 */
import type { BodyOpts, LinkEvent, PhoneStatus, RunSummary, WireFrame } from '@stacks/body-room';
import type { PageEvent } from '@stacks/body-room/react';

export const APP = 'Conductor';
/** The room's tick: a new frame waits at most one tick (16.7 ms) for a snapshot. */
export const TICK_HZ = 60;

/** The music's state, owned by the desktop. */
export const STATES = ['ready', 'playing', 'rest', 'paused'] as const;
export type ConductState = (typeof STATES)[number];

/** What the desktop reports and the phone shows: the state, the piece (0-2) and its section (0-3). */
export interface Conduct {
  st: ConductState;
  piece: number;
  sec: number;
}

export const GESTURES = ['begin', 'sweep', 'crescendo', 'sustain', 'rest', 'next'] as const;
export type GestureKind = (typeof GESTURES)[number];

/** One session (between a begin and the end of a run), as the room keeps it. Numbers only. */
export interface Session {
  mode: 'upper' | 'full';
  seconds: number;
  pieces: number;
  sections: number;
  gestures: Record<GestureKind, number>;
  pauses: number;
}

/** Latency to sound, ms (`docs/specs/198-conductor.md`, "Latency"). `output` null: the browser didn't report it. */
export interface SoundLatency {
  p50: number | null;
  p95: number | null;
  max: number | null;
  base: number | null;
  output: number | null;
}

/** What the desktop sends every 30 s and at the end; the room's results. No joints, positions or measurements. */
export interface ConductResults {
  sessions: Session[];
  sound: SoundLatency;
  particles: { min: number; max: number };
  telemetry: RunSummary | null;
}

export interface Results extends ConductResults {
  v: 1;
  /** Wall clock when the room started, ms since the epoch. */
  startedAt: number;
}

/** Events a page sends: the phone's and both pings (`PageEvent`), and the desktop's. */
export type ClientEvent =
  | PageEvent
  /** Screen: the phone's settings (the phone restarts tracking with them). */
  | { opts: Partial<BodyOpts> }
  /** Screen: ask the phone to start tracking again (after Stop or an error). */
  | { restart: true }
  /** Screen: the music's state changed. */
  | { conduct: Conduct }
  /** Screen: the run so far. */
  | { results: ConductResults; end?: true };

export type ServerEvent = LinkEvent;

/** The screen's snapshot: Mirror's (~740 B at most; a test holds it under 1 KB). */
export interface ScreenSnapshot {
  t: number;
  f?: WireFrame;
  ph: PhoneStatus;
  msg?: string;
  opts: BodyOpts;
}

/** The phone's snapshot: the settings to run with, and the music's state to show. */
export interface PhoneSnapshot {
  t: number;
  ph: PhoneStatus;
  opts: BodyOpts;
  run: number;
  g: Conduct;
}

export interface RefusedSnapshot {
  t: number;
  refused: true;
}

export type Snapshot = ScreenSnapshot | PhoneSnapshot | RefusedSnapshot;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nat = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;
const nullable = (v: unknown) => v === null || fin(v);

/** A `{ conduct }` from a browser: only the full shape. */
export function validConduct(v: unknown): Conduct | null {
  if (!isObj(v) || !STATES.includes(v.st as ConductState) || !nat(v.piece, 2) || !nat(v.sec, 3)) return null;
  return { st: v.st as ConductState, piece: v.piece as number, sec: v.sec as number };
}

/** The run summary, ported from Mirror's check. */
export function validSummary(v: unknown): RunSummary | null {
  if (!isObj(v)) return null;
  const lat = v.latency;
  const rate = v.rate;
  const pairList = (x: unknown, second: (y: unknown) => boolean) => Array.isArray(x) && x.length <= 200 && x.every((y) => Array.isArray(y) && y.length === 2 && fin(y[0]) && second(y[1]));
  if (!fin(v.seconds) || (v.mode !== 'upper' && v.mode !== 'full') || !fin(v.frames)) return null;
  if (!isObj(lat) || !nullable(lat.p50) || !nullable(lat.p95) || !nullable(lat.max) || !nullable(lat.bound)) return null;
  if (!isObj(rate) || !nullable(rate.desktop) || !nullable(rate.page)) return null;
  if (!pairList(v.thermal, (x) => typeof x === 'string' && x.length <= 16) || !pairList(v.levels, fin)) return null;
  return {
    seconds: v.seconds,
    mode: v.mode,
    frames: v.frames,
    latency: { p50: lat.p50 as number | null, p95: lat.p95 as number | null, max: lat.max as number | null, bound: lat.bound as number | null },
    rate: { desktop: rate.desktop as number | null, page: rate.page as number | null },
    thermal: v.thermal as [number, string][],
    levels: v.levels as [number, number][],
  };
}

const MAX_SESSIONS = 50;

/** `{ results }` from a browser: every field checked, nothing else kept. */
export function validResults(v: unknown): ConductResults | null {
  if (!isObj(v) || !Array.isArray(v.sessions) || v.sessions.length > MAX_SESSIONS) return null;
  const sessions: Session[] = [];
  for (const s of v.sessions) {
    if (!isObj(s) || (s.mode !== 'upper' && s.mode !== 'full') || !fin(s.seconds) || !nat(s.pieces, 1e6) || !nat(s.sections, 1e6) || !nat(s.pauses, 1e6)) return null;
    if (!isObj(s.gestures)) return null;
    const g = {} as Record<GestureKind, number>;
    for (const k of GESTURES) {
      if (!nat(s.gestures[k], 1e6)) return null;
      g[k] = s.gestures[k] as number;
    }
    sessions.push({ mode: s.mode, seconds: s.seconds, pieces: s.pieces as number, sections: s.sections as number, gestures: g, pauses: s.pauses as number });
  }
  const snd = v.sound;
  if (!isObj(snd) || !['p50', 'p95', 'max', 'base', 'output'].every((k) => nullable(snd[k]))) return null;
  const pt = v.particles;
  if (!isObj(pt) || !fin(pt.min) || !fin(pt.max)) return null;
  const telemetry = v.telemetry === null ? null : validSummary(v.telemetry);
  if (v.telemetry !== null && !telemetry) return null;
  return {
    sessions,
    sound: { p50: snd.p50 as number | null, p95: snd.p95 as number | null, max: snd.max as number | null, base: snd.base as number | null, output: snd.output as number | null },
    particles: { min: pt.min, max: pt.max },
    telemetry,
  };
}
