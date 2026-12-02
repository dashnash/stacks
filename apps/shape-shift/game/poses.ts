/**
 * The pose library (`docs/specs/179-shape-shift.md`, "The pose library") and the figure builder:
 * a pose's target angles drawn at a player's proportions, for the silhouettes, the demo's autopilot
 * and the tests. L/R are the player's own. No pose needs a jump, a squat, a balance or a step toward
 * the screen.
 */
import type { BodyJoint, BodyMode } from '@stacks/native';
import { H, MODE_FEATURES, W, type Feature } from './angles';

export type Targets = Partial<Record<Feature, number>>;

export interface Pose {
  id: string;
  name: string;
  /** Arms and shoulders (every version). */
  arms: { lUpper: number; lFore: number; rUpper: number; rFore: number; shoulders: number };
  /** Torso and legs for the full-body version (else upright, legs straight down). */
  legs?: Partial<Record<'torso' | 'lThigh' | 'lShin' | 'rThigh' | 'rShin', number>>;
  /** Which versions exist. */
  modes: readonly BodyMode[];
}

const BOTH: readonly BodyMode[] = ['upper', 'full'];
const FULL: readonly BodyMode[] = ['full'];
const arms = (lUpper: number, rUpper: number, lFore: number, rFore: number, shoulders = 0) => ({ lUpper, rUpper, lFore, rFore, shoulders });

export const POSES: readonly Pose[] = [
  { id: 't', name: 'T', arms: arms(90, -90, 90, -90), modes: BOTH },
  { id: 'reach', name: 'Reach', arms: arms(150, -150, 160, -160), modes: BOTH },
  { id: 'goalpost', name: 'Goalpost', arms: arms(90, -90, 180, 180), modes: BOTH },
  { id: 'wings', name: 'Wings down', arms: arms(55, -55, 55, -55), modes: BOTH },
  { id: 'leftUp', name: 'Left up', arms: arms(170, -90, 175, -90), modes: BOTH },
  { id: 'rightUp', name: 'Right up', arms: arms(90, -170, 90, -175), modes: BOTH },
  { id: 'leanLeft', name: 'Lean left', arms: arms(40, -170, 30, 140, 10), legs: { torso: 165 }, modes: BOTH },
  { id: 'leanRight', name: 'Lean right', arms: arms(170, -40, -140, -30, -10), legs: { torso: -165 }, modes: BOTH },
  { id: 'crown', name: 'Crown', arms: arms(135, -135, -120, 120), modes: BOTH },
  { id: 'star', name: 'Star', arms: arms(120, -120, 120, -120), legs: { lThigh: 30, rThigh: -30, lShin: 30, rShin: -30 }, modes: FULL },
  { id: 'hips', name: 'Hands on hips', arms: arms(30, -30, -40, 40), modes: FULL },
];

export const T_POSE = 0;
export const poseIndex = (id: string) => POSES.findIndex((p) => p.id === id);

/** The poses a mode plays (by index into `POSES`). */
export const modePoses = (mode: BodyMode) => POSES.flatMap((p, i) => (p.modes.includes(mode) ? [i] : []));

/** A pose's targets for a mode's features, or null when it has no version for that mode. */
export function targetsFor(pose: Pose, mode: BodyMode): Targets | null {
  if (!pose.modes.includes(mode)) return null;
  const all: Record<Feature, number> = { torso: 180, lThigh: 0, lShin: 0, rThigh: 0, rShin: 0, ...pose.legs, ...pose.arms };
  const out: Targets = {};
  for (const f of MODE_FEATURES[mode]) out[f] = all[f];
  return out;
}

/** A player's proportions, in pixels of the 720x1280 picture (half widths for shoulders and hips). */
export interface Proportions {
  shoulder: number;
  upperArm: number;
  forearm: number;
  torso: number;
  hip: number;
  thigh: number;
  shin: number;
  head: number;
}

/** Standard sizes: an adult about 2.5 m from the phone (as `fakeBody`'s standing figure). */
export const STANDARD: Proportions = { shoulder: 72, upperArm: 101, forearm: 101, torso: 358, hip: 43, thigh: 218, shin: 218, head: 90 };

/** Where a figure stands at standard sizes: full body by the root, upper body by the neck (0-1). */
export const ANCHOR: Record<BodyMode, { x: number; y: number }> = { full: { x: 0.5, y: 0.52 }, upper: { x: 0.5, y: 0.4 } };

export type Points = Partial<Record<BodyJoint, [number, number]>>;

const RAD = Math.PI / 180;
/** A unit step in a direction (0 down, +90 toward the picture's right), in pixels. */
const dir = (deg: number): [number, number] => [Math.sin(deg * RAD), Math.cos(deg * RAD)];

/**
 * The joints of a pose drawn at given proportions (0-1, unmirrored, as the camera would see it).
 * Full body hangs from the root (hips level), upper body from the neck; `anchor` is where that joint
 * goes. Upper body has no waist or legs (as Vision sees a seated player).
 */
export function figure(t: Targets, mode: BodyMode, prop: Proportions = STANDARD, anchor = ANCHOR[mode]): Points {
  const torso = t.torso ?? 180;
  const px: Partial<Record<BodyJoint, [number, number]>> = {};
  const at = (from: [number, number], deg: number, len: number): [number, number] => {
    const [dx, dy] = dir(deg);
    return [from[0] + dx * len, from[1] + dy * len];
  };
  const a: [number, number] = [anchor.x * W, anchor.y * H];
  let neck: [number, number];
  if (mode === 'full') {
    const root = a;
    px.root = root;
    px.leftHip = [root[0] + prop.hip, root[1]];
    px.rightHip = [root[0] - prop.hip, root[1]];
    px.leftKnee = at(px.leftHip, t.lThigh ?? 0, prop.thigh);
    px.rightKnee = at(px.rightHip, t.rThigh ?? 0, prop.thigh);
    px.leftAnkle = at(px.leftKnee, t.lShin ?? 0, prop.shin);
    px.rightAnkle = at(px.rightKnee, t.rShin ?? 0, prop.shin);
    neck = at(root, torso, prop.torso);
  } else neck = a;
  px.neck = neck;
  const sh = (t.shoulders ?? 0) * RAD;
  px.leftShoulder = [neck[0] + Math.cos(sh) * prop.shoulder, neck[1] + Math.sin(sh) * prop.shoulder];
  px.rightShoulder = [neck[0] - Math.cos(sh) * prop.shoulder, neck[1] - Math.sin(sh) * prop.shoulder];
  px.leftElbow = at(px.leftShoulder, t.lUpper ?? 0, prop.upperArm);
  px.rightElbow = at(px.rightShoulder, t.rUpper ?? 0, prop.upperArm);
  px.leftWrist = at(px.leftElbow, t.lFore ?? 0, prop.forearm);
  px.rightWrist = at(px.rightElbow, t.rFore ?? 0, prop.forearm);
  const nose = at(neck, torso, prop.head);
  px.nose = nose;
  px.leftEye = [nose[0] + prop.head * 0.12, nose[1] - prop.head * 0.15];
  px.rightEye = [nose[0] - prop.head * 0.12, nose[1] - prop.head * 0.15];
  px.leftEar = [nose[0] + prop.head * 0.25, nose[1] - prop.head * 0.05];
  px.rightEar = [nose[0] - prop.head * 0.25, nose[1] - prop.head * 0.05];
  const out: Points = {};
  for (const [k, v] of Object.entries(px) as [BodyJoint, [number, number]][]) out[k] = [v[0] / W, v[1] / H];
  return out;
}

/** Points as a frame's joints (for scoring a figure, and the fake). */
export const asJoints = (p: Points) => Object.fromEntries(Object.entries(p).map(([k, [x, y]]) => [k, { x, y, c: 1 }])) as Record<BodyJoint, { x: number; y: number; c: number }>;
