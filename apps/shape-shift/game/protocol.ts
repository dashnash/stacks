/**
 * What travels between the desktop (`screen`), the phone (`phone`) and the room's server
 * (`docs/specs/179-shape-shift.md`, "The wire"). The phone's frames, statuses, stats and pings are
 * `@stacks/body-room`'s (Mirror's); this file adds the game.
 */
import type { BodyJoint, BodyMode } from '@stacks/native';
import type { BodyOpts, LinkEvent, PhoneStatus, RunSummary, WireFrame } from '@stacks/body-room';
import type { PageEvent } from '@stacks/body-room/react';
import type { Feature } from './angles';
import type { CalCheck } from './calibrate';
import type { Proportions } from './poses';
import type { FeatureGrade, Grade } from './score';

export const APP = 'Shape Shift';
/** A new frame waits at most one tick (16.7 ms) for a snapshot, as in Mirror. */
export const TICK_HZ = 60;
/** Tracking lost this long in a row pauses the game. */
export const LOST_PAUSE_MS = 1500;
/** No frame for this long counts as lost. */
export const STALE_LOST_MS = 500;
/** Paused and out of view this long: the game ends with its results. */
export const QUIT_AWAY_MS = 60_000;

/** `lobby`: waiting for the phone; `calib`: hold a T; `count`: 3-2-1; `play`; `paused`; `over`: the results. */
export type GameState = 'lobby' | 'calib' | 'count' | 'play' | 'paused' | 'over';
/** Why the game paused: tracking lost, the phone stopped, the desktop left, or the desktop's Pause. */
export type PauseCause = 'lost' | 'phone' | 'screen' | 'desk';
export type Command = 'start' | 'pause' | 'resume' | 'recalibrate' | 'end' | 'new' | 'standard';
export const COMMANDS: readonly Command[] = ['start', 'pause', 'resume', 'recalibrate', 'end', 'new', 'standard'];

/** The game in the screen's snapshot (`g`). */
export interface GameView {
  st: GameState;
  /** The next silhouette's index, and how many in a game. */
  i: number;
  n: number;
  /** Visible silhouettes: [pose index, ms until it arrives (from the snapshot's `t`), ms it is visible for]. */
  sil?: [number, number, number][];
  /** Score and streak. */
  sc: number;
  sk: number;
  /** The latency budget, ms. */
  b: number;
  /** Calibration: the hold's progress 0-1, the failing check (and joint), and whether it gave up. */
  cal?: { p: number; why?: CalCheck; j?: BodyJoint; fail?: true };
  /** Countdown left, ms. */
  cd?: number;
  pc?: PauseCause;
  /** Playing with standard sizes. */
  std?: true;
  /** Frames this game that arrived after their silhouette was decided. */
  lt?: number;
  /** Paused for Recalibrate: only a T (or standard sizes) goes on. */
  rc?: true;
}

/** The screen's snapshot. */
export interface ScreenSnapshot {
  t: number;
  f?: WireFrame;
  ph: PhoneStatus;
  msg?: string;
  opts: BodyOpts;
  g: GameView;
}

/** The phone's snapshot: its settings, and the game in brief. */
export interface PhoneSnapshot {
  t: number;
  ph: PhoneStatus;
  opts: BodyOpts;
  run: number;
  /** `next`: the first visible silhouette as [pose index, ms until it arrives, its index in the game]. */
  g: { st: GameState; sc: number; cd?: number; pc?: PauseCause; next?: [number, number, number] };
}

export interface RefusedSnapshot {
  t: number;
  refused: true;
}

export type Snapshot = ScreenSnapshot | PhoneSnapshot | RefusedSnapshot;

/** One silhouette decided (to both of the owner's seats). */
export interface Verdict {
  i: number;
  pose: number;
  grade: Grade;
  points: number;
  total: number;
  streak: number;
  /** Each scored feature's grade at the best frame (in `MODE_FEATURES[mode]` order), or null with no frame. */
  features: FeatureGrade[] | null;
  /** The hold: how long, its quality, its worst feature and that feature's mean error (null: absent). */
  hold: number | null;
  quality: number | null;
  worst: [Feature, number | null] | null;
  /** How long after the arrival it was decided, ms of game time. */
  after: number;
}

/** A finished game, as the room's results keep it: no joints, angles or body measurements. */
export interface GameResult {
  mode: BodyMode;
  seconds: number;
  score: number;
  max: number;
  perfect: number;
  good: number;
  miss: number;
  pauses: number;
  calibrations: number;
  budget: number;
  standard: boolean;
  /** Frames that arrived after their silhouette was decided, per silhouette. */
  late: number[];
}

export interface Results {
  v: 1;
  startedAt: number;
  games: GameResult[];
  telemetry: RunSummary | null;
}

/** Events the desktop sends (beyond the pings). */
export type ScreenEvent =
  | { game: Command }
  | { budget: number }
  | { opts: Partial<BodyOpts> }
  | { restart: true }
  | { summary: RunSummary };

export type ClientEvent = PageEvent | ScreenEvent;

/** Events the room sends. */
export type ServerEvent =
  | LinkEvent
  | { verdict: Verdict }
  /** To the owner's screen: the calibration (never logged or stored). */
  /** `again`: re-sent to a desktop that joined after it (not a new calibration). */
  | { cal: { prop: Proportions; tilt: number; standard?: boolean; again?: true } }
  /** A state change, for the run log. */
  /** `fail`: calibration gave up after 60 s (`why`: its most frequent failing check, if any). `fresh`: a new game's countdown. */
  | { phase: { st: GameState; pc?: PauseCause; why?: CalCheck; fail?: true; fresh?: true } }
  | { over: GameResult };
