/**
 * Limb directions (`docs/specs/179-shape-shift.md`, "Poses and scoring"). A bone's direction is its
 * angle in the picture, from its inner joint to its outer joint, in pixels (x × 720, y × 1280):
 * 0° straight down, +90° toward the player's own left (the picture's right: coordinates are
 * unmirrored), −90° toward their right, ±180° straight up. The shoulder line is measured from level
 * instead, positive when the left shoulder is lower.
 */
import type { BodyFrame, BodyJoint, BodyMode } from '@stacks/native';

export const W = 720;
export const H = 1280;

export type Feature = 'lUpper' | 'lFore' | 'rUpper' | 'rFore' | 'shoulders' | 'torso' | 'lThigh' | 'lShin' | 'rThigh' | 'rShin';

/** Each feature's bone: [inner, outer]. */
export const FEATURE_BONES: Record<Feature, readonly [BodyJoint, BodyJoint]> = {
  lUpper: ['leftShoulder', 'leftElbow'],
  lFore: ['leftElbow', 'leftWrist'],
  rUpper: ['rightShoulder', 'rightElbow'],
  rFore: ['rightElbow', 'rightWrist'],
  shoulders: ['rightShoulder', 'leftShoulder'],
  torso: ['root', 'neck'],
  lThigh: ['leftHip', 'leftKnee'],
  lShin: ['leftKnee', 'leftAnkle'],
  rThigh: ['rightHip', 'rightKnee'],
  rShin: ['rightKnee', 'rightAnkle'],
};

/** The features scored in each mode (seated has no waist, so no torso or legs). */
export const MODE_FEATURES: Record<BodyMode, readonly Feature[]> = {
  upper: ['lUpper', 'lFore', 'rUpper', 'rFore', 'shoulders'],
  full: ['lUpper', 'lFore', 'rUpper', 'rFore', 'shoulders', 'torso', 'lThigh', 'lShin', 'rThigh', 'rShin'],
};

export const FEATURE_NAMES: Record<Feature, string> = {
  lUpper: 'left upper arm',
  lFore: 'left forearm',
  rUpper: 'right upper arm',
  rFore: 'right forearm',
  shoulders: 'shoulders',
  torso: 'torso',
  lThigh: 'left thigh',
  lShin: 'left shin',
  rThigh: 'right thigh',
  rShin: 'right shin',
};

const UPPER_JOINTS: BodyJoint[] = ['neck', 'leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist'];
/** The joints that must be present for calibration, and that every pose keeps in the picture. */
export const SCORING_JOINTS: Record<BodyMode, readonly BodyJoint[]> = {
  upper: UPPER_JOINTS,
  full: [...UPPER_JOINTS, 'root', 'leftHip', 'rightHip', 'leftKnee', 'rightKnee', 'leftAnkle', 'rightAnkle'],
};

const DEG = 180 / Math.PI;

/** An angle wrapped into (−180, 180]. */
export function wrap(a: number): number {
  const r = (((a + 180) % 360) + 360) % 360 - 180;
  return r === -180 ? 180 : r;
}

type Pt = { x: number; y: number };

/** A bone's direction (0 down, +90 the player's left), with the phone's tilt taken off. */
export function direction(a: Pt, b: Pt, tilt = 0): number {
  return wrap(Math.atan2((b.x - a.x) * W, (b.y - a.y) * H) * DEG + tilt);
}

/** The shoulder line (right → left shoulder) from level, positive when the left shoulder is lower. */
export function level(right: Pt, left: Pt, tilt = 0): number {
  return wrap(Math.atan2((left.y - right.y) * H, (left.x - right.x) * W) * DEG - tilt);
}

/** Every feature's angle in a frame (null when a joint is absent: never guessed). */
export function features(frame: Pick<BodyFrame, 'joints'>, tilt = 0): Record<Feature, number | null> {
  const out = {} as Record<Feature, number | null>;
  for (const f of Object.keys(FEATURE_BONES) as Feature[]) {
    const [i, o] = FEATURE_BONES[f];
    const a = frame.joints[i];
    const b = frame.joints[o];
    out[f] = !a || !b ? null : f === 'shoulders' ? level(a, b, tilt) : direction(a, b, tilt);
  }
  return out;
}

/** The difference between two angles, 0-180. */
export const angleError = (a: number, b: number) => Math.abs(wrap(a - b));
