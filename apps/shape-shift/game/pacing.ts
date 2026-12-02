/**
 * Pacing (`docs/specs/179-shape-shift.md`, "Pacing and latency"). The latency budget `B` is the p95
 * capture-to-draw the game is paced for: an assumed default until the gate measures it. A window is
 * at least a hold plus three budgets (see, correct, see again); a silhouette is visible at least
 * its window plus 1.5 s; the room decides `B` after the window closes, to let late frames in.
 */
import type { BodyMode } from '@stacks/native';
import { GRACE_MS, HOLD_MS } from './score';
import { modePoses, poseIndex } from './poses';

/** The assumed p95 capture to draw (not measured). */
export const DEFAULT_BUDGET_MS = 250;
export const BUDGET = { min: 150, max: 600, step: 50 } as const;
/** Silhouettes in a game, in levels of four. */
export const GAME_LENGTH = 12;
export const PER_LEVEL = 4;
export const COUNTDOWN_MS = 3000;

export const LEVELS = [
  { visible: 5000, gap: 6000, window: 2000 },
  { visible: 4000, gap: 5000, window: 1500 },
  { visible: 3000, gap: 4000, window: 1200 },
] as const;

export interface Pace {
  /** How long the silhouette is on screen before it arrives. */
  visible: number;
  /** Time from the previous arrival (or the start) to this one. */
  gap: number;
  /** The hold must lie between `A − window` and `A + GRACE_MS`. */
  window: number;
}

export const validBudget = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= BUDGET.min && v <= BUDGET.max && v % BUDGET.step === 0;

export const levelOf = (i: number) => Math.min(LEVELS.length - 1, Math.floor(i / PER_LEVEL));

/** A silhouette's pace at a budget: the level's, lengthened by the floors, never shortened. */
export function paceFor(i: number, budget: number): Pace {
  const l = LEVELS[levelOf(i)]!;
  const window = Math.max(l.window, HOLD_MS + 3 * budget);
  const visible = Math.max(l.visible, window + 1500);
  // Windows never overlap: the next one opens after this one is decided.
  const gap = Math.max(l.gap, window + GRACE_MS + budget + 100);
  return { visible, gap, window };
}

/** When the room decides a silhouette, after its arrival. */
export const decideAfter = (budget: number) => GRACE_MS + budget;

/** A small seeded random (mulberry32). */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A game's poses (indexes into `POSES`): T and Reach first, then a seeded shuffle, never the same twice in a row. */
export function sequence(mode: BodyMode, seed: number, length = GAME_LENGTH): number[] {
  const rnd = random(seed);
  const pool = modePoses(mode);
  const out = [poseIndex('t'), poseIndex('reach')];
  let bag: number[] = [];
  while (out.length < length) {
    if (!bag.length) {
      bag = [...pool];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [bag[i], bag[j]] = [bag[j]!, bag[i]!];
      }
    }
    const next = bag.shift()!;
    if (next === out[out.length - 1]) {
      // Later in this bag, or (last in it) dropped for a fresh bag.
      if (bag.length) bag.push(next);
      continue;
    }
    out.push(next);
  }
  return out.slice(0, length);
}
