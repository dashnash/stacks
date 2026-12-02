/**
 * Calibration: hold a T (`docs/specs/179-shape-shift.md`, "Setup and calibration"). Every frame is
 * checked; the hold passes after 1 s of passing frames (by capture time, gaps ≤ 120 ms). It measures
 * the phone's tilt and the player's proportions, which draw the silhouettes at their size. Nothing
 * measured here is logged or stored.
 */
import type { BodyFrame, BodyJoint, BodyMode } from '@stacks/native';
import { angleError, direction, FEATURE_BONES, H, level, SCORING_JOINTS, W } from './angles';
import { GAP_MS } from './score';
import { STANDARD, type Proportions } from './poses';

export const CAL_HOLD_MS = 1000;
/** After this long without a pass, the first calibration says it didn't work (and offers standard sizes). */
export const CAL_GIVE_UP_MS = 60_000;
/** Arms within this many degrees of level. */
export const ARM_LEVEL_DEG = 25;
/** The phone may lean this much (then it is taken off every angle). */
export const MAX_TILT_DEG = 10;
/** Every scoring joint this far inside the picture (a fraction of each side). */
export const EDGE = 0.03;
/** Distance bounds: standing, nose to ankles as a fraction of the height; seated, shoulder to shoulder of the width. */
export const SPAN = { full: { min: 0.3, max: 0.92 }, upper: { min: 0.12, max: 0.45 } } as const;

export type CalCheck = 'nobody' | 'feet' | 'missing' | 'tilt' | 'arms' | 'edge' | 'headroom' | 'far' | 'close';

export interface Calibration {
  tilt: number;
  prop: Proportions;
  /** True for "Play with standard sizes". */
  standard?: boolean;
}

export const STANDARD_CAL: Calibration = { tilt: 0, prop: STANDARD, standard: true };

export type CalResult = { ok: true; tilt: number; prop: Partial<Proportions> } | { ok: false; why: CalCheck; joint?: BodyJoint };

type J = BodyFrame['joints'];
const dist = (j: J, a: BodyJoint, b: BodyJoint) => Math.hypot((j[a]!.x - j[b]!.x) * W, (j[a]!.y - j[b]!.y) * H);
const mid = (j: J, a: BodyJoint, b: BodyJoint) => ({ x: (j[a]!.x + j[b]!.x) / 2, y: (j[a]!.y + j[b]!.y) / 2 });

/** One frame of the T against every check, in order; a pass carries what it measured. */
export function checkT(frame: Pick<BodyFrame, 'joints' | 'people'>, mode: BodyMode): CalResult {
  const j = frame.joints;
  if (frame.people === 0 || !Object.keys(j).length) return { ok: false, why: 'nobody' };
  const missing = SCORING_JOINTS[mode].find((n) => !j[n]);
  if (missing) return { ok: false, why: /Ankle|Knee/.test(missing) ? 'feet' : 'missing', joint: missing };
  const tilt = level(j.rightShoulder!, j.leftShoulder!);
  if (Math.abs(tilt) > MAX_TILT_DEG) return { ok: false, why: 'tilt' };
  for (const f of ['lUpper', 'lFore'] as const) {
    const [a, b] = FEATURE_BONES[f];
    if (angleError(direction(j[a]!, j[b]!, tilt), 90) > ARM_LEVEL_DEG) return { ok: false, why: 'arms' };
  }
  for (const f of ['rUpper', 'rFore'] as const) {
    const [a, b] = FEATURE_BONES[f];
    if (angleError(direction(j[a]!, j[b]!, tilt), -90) > ARM_LEVEL_DEG) return { ok: false, why: 'arms' };
  }
  for (const n of SCORING_JOINTS[mode]) {
    const p = j[n]!;
    if (p.x < EDGE || p.x > 1 - EDGE || p.y < EDGE || p.y > 1 - EDGE) return { ok: false, why: 'edge', joint: n };
  }
  const upperArm = (dist(j, 'leftShoulder', 'leftElbow') + dist(j, 'rightShoulder', 'rightElbow')) / 2;
  const forearm = (dist(j, 'leftElbow', 'leftWrist') + dist(j, 'rightElbow', 'rightWrist')) / 2;
  const topShoulder = Math.min(j.leftShoulder!.y, j.rightShoulder!.y) * H;
  if (topShoulder - (upperArm + forearm) < EDGE * H) return { ok: false, why: 'headroom' };
  const shoulder = dist(j, 'leftShoulder', 'rightShoulder') / 2;
  const prop: Partial<Proportions> = { shoulder, upperArm, forearm };
  if (j.nose) prop.head = dist(j, 'nose', 'neck');
  if (mode === 'full') {
    const ankles = mid(j, 'leftAnkle', 'rightAnkle');
    const span = j.nose ? ankles.y - j.nose.y : ankles.y - j.neck!.y;
    if (span < SPAN.full.min) return { ok: false, why: 'far' };
    if (span > SPAN.full.max) return { ok: false, why: 'close' };
    prop.torso = dist(j, 'root', 'neck');
    prop.hip = dist(j, 'leftHip', 'rightHip') / 2;
    prop.thigh = (dist(j, 'leftHip', 'leftKnee') + dist(j, 'rightHip', 'rightKnee')) / 2;
    prop.shin = (dist(j, 'leftKnee', 'leftAnkle') + dist(j, 'rightKnee', 'rightAnkle')) / 2;
  } else {
    const span = (shoulder * 2) / W;
    if (span < SPAN.upper.min) return { ok: false, why: 'far' };
    if (span > SPAN.upper.max) return { ok: false, why: 'close' };
  }
  return { ok: true, tilt, prop };
}

const JOINT_WORDS: Partial<Record<BodyJoint, string>> = {
  leftWrist: 'left wrist',
  rightWrist: 'right wrist',
  leftElbow: 'left elbow',
  rightElbow: 'right elbow',
  leftShoulder: 'left shoulder',
  rightShoulder: 'right shoulder',
  neck: 'neck',
  root: 'waist',
  leftHip: 'left hip',
  rightHip: 'right hip',
  leftKnee: 'left knee',
  rightKnee: 'right knee',
  leftAnkle: 'left ankle',
  rightAnkle: 'right ankle',
};

/** What the desktop says for a failing check. */
export function calSays(why: CalCheck, mode: BodyMode, joint?: BodyJoint): string {
  switch (why) {
    case 'nobody':
      return mode === 'full' ? 'Step into view and hold a T.' : 'Sit in view and hold a T.';
    case 'feet':
      return 'Your feet are out of the picture: step back.';
    case 'missing':
      return `Can't see your ${(joint && JOINT_WORDS[joint]) ?? 'whole body'}.`;
    case 'tilt':
      return 'The phone is tilted: prop it straight.';
    case 'arms':
      return 'Straighten your arms, level with your shoulders.';
    case 'edge':
      return mode === 'full' ? "You're at the edge of the picture: step back to the middle." : "You're at the edge of the picture: sit back, in the middle.";
    case 'headroom':
      return mode === 'full' ? 'Your hands would leave the picture when raised: step back.' : 'Your hands would leave the picture when raised: sit back.';
    case 'far':
      return 'Come closer.';
    case 'close':
      return mode === 'full' ? 'Step back.' : 'Sit back.';
  }
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
};

/**
 * The T hold over time: feed it every frame (capture time `t`); `progress` is 0-1, and when the
 * hold reaches `CAL_HOLD_MS` `feed` returns the calibration (medians over the hold).
 */
export class TCalibrator {
  private run: { t: number; tilt: number; prop: Partial<Proportions> }[] = [];
  /** The last failing check (null after a passing frame), and how often each failed since `reset`. */
  why: { check: CalCheck; joint?: BodyJoint } | null = null;
  counts: Partial<Record<CalCheck, number>> = {};

  constructor(private readonly mode: BodyMode) {}

  get progress(): number {
    if (this.run.length < 2) return 0;
    return Math.min(1, (this.run[this.run.length - 1]!.t - this.run[0]!.t) / CAL_HOLD_MS);
  }

  /** The most frequent failing check since `reset` (the "didn't work" reason). */
  get mostFrequent(): CalCheck | null {
    let best: CalCheck | null = null;
    for (const [k, n] of Object.entries(this.counts) as [CalCheck, number][]) if (k !== 'nobody' && (!best || n > this.counts[best]!)) best = k;
    return best ?? (this.counts.nobody ? 'nobody' : null);
  }

  feed(frame: Pick<BodyFrame, 'joints' | 'people'>, t: number): Calibration | null {
    const r = checkT(frame, this.mode);
    const last = this.run[this.run.length - 1];
    if (!r.ok) {
      this.why = { check: r.why, ...(r.joint ? { joint: r.joint } : {}) };
      this.counts[r.why] = (this.counts[r.why] ?? 0) + 1;
      // A failing frame breaks the hold only once it has gone on longer than a gap.
      if (last && t - last.t > GAP_MS) this.run = [];
      return null;
    }
    this.why = null;
    if (last && t - last.t > GAP_MS) this.run = [];
    if (last && t <= last.t) return null;
    this.run.push({ t, tilt: r.tilt, prop: r.prop });
    if (this.progress < 1) return null;
    const prop = { ...STANDARD };
    for (const k of Object.keys(STANDARD) as (keyof Proportions)[]) {
      const v = this.run.flatMap((x) => (x.prop[k] === undefined ? [] : [x.prop[k]!]));
      if (v.length) prop[k] = median(v);
    }
    const cal = { tilt: median(this.run.map((x) => x.tilt)), prop };
    this.run = [];
    return cal;
  }

  /** Start over (a new attempt). */
  reset(): void {
    this.run = [];
    this.why = null;
    this.counts = {};
  }

  /** Drop the hold in progress (the T is only read when the game isn't running). */
  drop(): void {
    this.run = [];
  }
}
