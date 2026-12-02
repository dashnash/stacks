/**
 * What travels between the desktop (`screen`), the phone (`phone`) and the room's server
 * (`docs/specs/179-mirror.md`, "The wire"). Shared by `game/server.ts` and the web UI.
 */
import type { BodyMode, BodyStats } from '@stacks/native';

/** Device labels (`useGameRoom(roomId, { device })`). */
export const DEVICE = { screen: 'screen', phone: 'phone' } as const;

/** The room's tick: a new frame waits at most one tick (16.7 ms) for a snapshot. */
export const TICK_HZ = 60;
/** The phone asks for this many outline points: what keeps a screen snapshot under ~1 KB. */
export const OUTLINE_POINTS = 64;
/** Coordinates go as integers 0..QUANT (the protocol's 3 decimals, nothing lost). */
export const QUANT = 999;
/**
 * The room ends this long after its screen seat is gone (the runtime lets a seat go 20 s after it
 * drops): a phone left tracking would otherwise hold the room open until `maxHours`.
 */
export const SCREEN_GONE_END_MS = 60_000;
/** The phone is `away` after this long with nothing from it (it pings every second). */
export const AWAY_MS = 3000;

/**
 * One frame from the phone (unreliable input, one per frame, ≤ 30/s). `j` holds x, y per joint in
 * `BODY_JOINTS` order (0-999; -1 for an absent joint); `o` the outline's x, y pairs.
 */
export interface PhoneInput {
  /** The phone page's frame sequence: it runs on across restarts, and from 0 only when the page loads. */
  s: number;
  /** Capture time, in server milliseconds. */
  tc: number;
  /** People seen (0: nobody). */
  p: number;
  j: number[];
  o?: number[];
}

/** A frame as the server keeps it: the input plus when it arrived (server ms). */
export interface WireFrame extends PhoneInput {
  at: number;
}

/** What the desktop chooses for the phone. */
export interface Opts {
  mode: BodyMode;
  outline: boolean;
  preview: 'inset' | 'full';
}
export const DEFAULT_OPTS: Opts = { mode: 'upper', outline: true, preview: 'inset' };

/**
 * The phone's state, as the desktop shows it. `none`: no phone has joined; `starting`: it joined
 * and is asking for the camera; `old`: DashyHQ before 1.2.0; `denied`: camera access is off;
 * `away`: nothing from it for `AWAY_MS`.
 */
export type PhoneStatus = 'none' | 'starting' | 'live' | 'paused' | 'stopped' | 'unsupported' | 'old' | 'denied' | 'forbidden' | 'failed' | 'away';
export const PHONE_STATUSES: readonly PhoneStatus[] = ['none', 'starting', 'live', 'paused', 'stopped', 'unsupported', 'old', 'denied', 'forbidden', 'failed', 'away'];
/** What a phone may report about itself (the server works out `none` and `away`). */
export type ReportedStatus = Exclude<PhoneStatus, 'none' | 'away'>;

/** The phone's stats event: the app's `onStats` plus what the phone's page measured. */
export interface PhoneStats extends BodyStats {
  /** Frames reaching the phone's page in the last second. */
  page: number;
  /** The phone's clock error bound, ms (half its best round trip). */
  bound: number | null;
  /** The phone's best round trip to the server, ms. */
  rtt: number | null;
  /** DashyHQ's version (`app.info`). */
  app?: string;
}

/** A run's summary, sent by the desktop every 30 s and on Stop; it becomes the room's results. Never joints. */
export interface RunSummary {
  seconds: number;
  mode: BodyMode;
  frames: number;
  latency: { p50: number | null; p95: number | null; max: number | null; bound: number | null };
  rate: { desktop: number | null; page: number | null };
  thermal: [number, string][];
  levels: [number, number][];
}

export interface Results extends RunSummary {
  v: 1;
  /** Wall clock when the room started, ms since the epoch. */
  startedAt: number;
}

/** Events a page sends (both seats ping; the rest by seat). */
export type ClientEvent =
  | { ping: number }
  /** Phone: its state, with the app's message when it has one. */
  | { status: ReportedStatus; message?: string }
  /** Phone: about once a second. */
  | { stats: PhoneStats }
  /** Screen: the phone's settings (the phone restarts tracking with them). */
  | { opts: Partial<Opts> }
  /** Screen: ask the phone to start tracking again (after Stop or an error). */
  | { restart: true }
  /** Screen: the run so far. */
  | { summary: RunSummary };

/** Events the server sends one seat. */
export type ServerEvent =
  | { pong: { c: number; s: number } }
  /** To the screen: the phone's stats, as they come. */
  | { stats: PhoneStats }
  /** To a seat of someone who doesn't own the room. */
  | { notYours: true };

/** The screen's snapshot (~740 B at most: a test holds it under 1 KB). */
export interface ScreenSnapshot {
  /** Server time it was made, ms. */
  t: number;
  /** The newest frame (absent until one comes). */
  f?: WireFrame;
  ph: PhoneStatus;
  /** The app's message with `failed` / `forbidden`. */
  msg?: string;
  opts: Opts;
}

/** The phone's snapshot (tiny): the settings to run with. `run` goes up on each restart request. */
export interface PhoneSnapshot {
  t: number;
  ph: PhoneStatus;
  opts: Opts;
  run: number;
}

/** Anyone else's seat gets this. */
export interface RefusedSnapshot {
  t: number;
  refused: true;
}

export type Snapshot = ScreenSnapshot | PhoneSnapshot | RefusedSnapshot;
