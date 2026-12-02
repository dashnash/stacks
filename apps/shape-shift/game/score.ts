/**
 * Scoring (`docs/specs/179-shape-shift.md`, "Poses and scoring"). A frame is scored against a
 * pose's targets feature by feature; a pose counts when matching frames, by capture time, are held
 * long enough inside its window. Absent joints score 0 and are never guessed.
 */
import { angleError, type Feature } from './angles';
import type { Targets } from './poses';

/** Full credit within this many degrees… */
export const FULL_DEG = 20;
/** …and none at this many or more, in a straight line between. */
export const ZERO_DEG = 40;
/** A frame matches at this score or more, with no feature off (`ZERO_DEG` or more) or absent. */
export const MATCH = 0.75;
/** A hold of this quality or more is Perfect. */
export const PERFECT = 0.9;
/** Matching frames must span this long… */
export const HOLD_MS = 400;
/** …with no gap between them longer than this (about three frames at 30/s). */
export const GAP_MS = 120;
/** A hold may end this long after the silhouette arrives. */
export const GRACE_MS = 150;

export const POINTS = { perfect: 100, good: 60, miss: 0 } as const;
export const STREAK_BONUS = 10;
export const STREAK_CAP = 50;

export type Grade = 'perfect' | 'good' | 'miss';
export type FeatureGrade = 'hit' | 'close' | 'off' | 'absent';

/** One feature's score for an error in degrees (null: a joint is absent). */
export function featureScore(err: number | null): number {
  if (err === null) return 0;
  if (err <= FULL_DEG) return 1;
  if (err >= ZERO_DEG) return 0;
  return (ZERO_DEG - err) / (ZERO_DEG - FULL_DEG);
}

export function featureGrade(err: number | null): FeatureGrade {
  if (err === null) return 'absent';
  return err <= FULL_DEG ? 'hit' : err < ZERO_DEG ? 'close' : 'off';
}

export interface FrameScore {
  /** Mean of the features' scores, 0-1. */
  score: number;
  /**
   * The frame matches the pose: a mean of `MATCH` or more and every feature present and under
   * `ZERO_DEG` (so in full body, where the legs agree in most poses, every limb of the pose counts).
   */
  match: boolean;
  /** Each target feature's error in degrees (null when absent), in the targets' order. */
  errors: [Feature, number | null][];
}

/** A frame's feature angles against a pose's targets. */
export function scoreFrame(angles: Record<Feature, number | null>, targets: Targets): FrameScore {
  const errors: [Feature, number | null][] = [];
  let sum = 0;
  for (const [f, target] of Object.entries(targets) as [Feature, number][]) {
    const a = angles[f];
    const err = a === null || a === undefined ? null : angleError(a, target);
    errors.push([f, err]);
    sum += featureScore(err);
  }
  const score = errors.length ? sum / errors.length : 0;
  return { score, match: score >= MATCH && errors.every(([, e]) => e !== null && e < ZERO_DEG), errors };
}

/** A scored frame, at its capture time. */
export interface Sample {
  t: number;
  score: number;
  match: boolean;
  errors: [Feature, number | null][];
}

export interface Hold {
  start: number;
  end: number;
  /** Mean score of its matching frames. */
  quality: number;
  frames: number;
  /** The feature with the largest mean error over the hold (absent counts as worst). */
  worst: [Feature, number | null] | null;
}

/**
 * The best hold among `samples` (any order) with capture times in [from, to]: runs of matching
 * frames with no gap over `GAP_MS`, spanning at least `HOLD_MS`; the best is the highest quality.
 */
export function bestHold(samples: readonly Sample[], from: number, to: number): Hold | null {
  const inside = samples.filter((s) => s.t >= from && s.t <= to).sort((a, b) => a.t - b.t);
  let best: Hold | null = null;
  let run: Sample[] = [];
  const close = () => {
    if (run.length && run[run.length - 1]!.t - run[0]!.t >= HOLD_MS) {
      const quality = run.reduce((s, x) => s + x.score, 0) / run.length;
      if (!best || quality > best.quality) best = { start: run[0]!.t, end: run[run.length - 1]!.t, quality, frames: run.length, worst: worstOf(run) };
    }
    run = [];
  };
  for (const s of inside) {
    if (!s.match) continue;
    if (run.length && s.t - run[run.length - 1]!.t > GAP_MS) close();
    run.push(s);
  }
  close();
  return best;
}

function worstOf(run: readonly Sample[]): [Feature, number | null] | null {
  const byFeature = new Map<Feature, { sum: number; n: number; absent: boolean }>();
  for (const s of run)
    for (const [f, e] of s.errors) {
      const m = byFeature.get(f) ?? { sum: 0, n: 0, absent: false };
      if (e === null) m.absent = true;
      else {
        m.sum += e;
        m.n++;
      }
      byFeature.set(f, m);
    }
  let worst: [Feature, number | null] | null = null;
  let worstKey = -1;
  for (const [f, m] of byFeature) {
    const key = m.absent ? Infinity : m.sum / m.n;
    if (key > worstKey) {
      worstKey = key;
      worst = [f, m.absent ? null : Math.round((m.sum / m.n) * 10) / 10];
    }
  }
  return worst;
}

export const gradeOf = (hold: Hold | null): Grade => (!hold ? 'miss' : hold.quality >= PERFECT ? 'perfect' : 'good');

/** Points for a grade with the streak of hits before it (the bonus grows with the streak, capped). */
export function pointsFor(grade: Grade, streakBefore: number): number {
  if (grade === 'miss') return 0;
  return POINTS[grade] + Math.min(STREAK_CAP, STREAK_BONUS * streakBefore);
}

/** The limbs to colour at the verdict: from the hold's best frame, or the window's best frame on a miss. */
export function limbGrades(samples: readonly Sample[], from: number, to: number, hold: Hold | null): FeatureGrade[] | null {
  const inside = samples.filter((s) => s.t >= from && s.t <= to && (!hold || (s.t >= hold.start && s.t <= hold.end)));
  if (!inside.length) return null;
  const best = inside.reduce((a, b) => (b.score > a.score ? b : a));
  return best.errors.map(([, e]) => featureGrade(e));
}
