/**
 * What travels between the desktop (`screen`), the phone (`phone`) and the room's server
 * (`docs/specs/179-mirror.md`, "The wire"). The phone's frames, statuses, stats and pings are
 * `@stacks/body-room`'s; this file adds Mirror's snapshots and the desktop's controls.
 */
import type { BodyOpts, LinkEvent, PhoneStatus, RunSummary, WireFrame } from '@stacks/body-room';
import type { PageEvent } from '@stacks/body-room/react';

export const APP = 'Mirror';
/** The room's tick: a new frame waits at most one tick (16.7 ms) for a snapshot. */
export const TICK_HZ = 60;

export interface Results extends RunSummary {
  v: 1;
  /** Wall clock when the room started, ms since the epoch. */
  startedAt: number;
}

/** Events a page sends: the phone's and both pings (`PageEvent`, the package's), and the desktop's controls. */
export type ClientEvent =
  | PageEvent
  /** Screen: the phone's settings (the phone restarts tracking with them). */
  | { opts: Partial<BodyOpts> }
  /** Screen: ask the phone to start tracking again (after Stop or an error). */
  | { restart: true }
  /** Screen: the run so far. */
  | { summary: RunSummary };

/** Events the server sends one seat: pongs, the phone's stats to the screen, and `notYours` (`PhoneLink`'s). */
export type ServerEvent = LinkEvent;

/** The screen's snapshot (~740 B at most: a test holds it under 1 KB). */
export interface ScreenSnapshot {
  /** Server time it was made, ms. */
  t: number;
  /** The newest frame (absent until one comes). */
  f?: WireFrame;
  ph: PhoneStatus;
  /** The app's message with `failed` / `forbidden`. */
  msg?: string;
  opts: BodyOpts;
}

/** The phone's snapshot (tiny): the settings to run with. `run` goes up on each restart request. */
export interface PhoneSnapshot {
  t: number;
  ph: PhoneStatus;
  opts: BodyOpts;
  run: number;
}

/** Anyone else's seat gets this. */
export interface RefusedSnapshot {
  t: number;
  refused: true;
}

export type Snapshot = ScreenSnapshot | PhoneSnapshot | RefusedSnapshot;
