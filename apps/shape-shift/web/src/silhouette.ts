/**
 * The silhouette (`docs/specs/179-shape-shift.md`, "Display"): a translucent figure with thick limbs
 * at the player's calibrated proportions, drawn over the wireframe and mirrored the same way. It
 * starts small and faint in the middle of the box and grows to life size, anchored at the player's
 * neck, by its arrival. At the verdict its limbs light up hit, close, off or absent.
 */
import type { BodyJoint, BodyMode } from '@stacks/native';
import { FEATURE_BONES, MODE_FEATURES, type Feature } from '../../game/angles';
import { ANCHOR, figure, POSES, STANDARD, targetsFor, type Points, type Proportions } from '../../game/poses';
import type { FeatureGrade } from '../../game/score';

export const SIL_COLORS = { body: '#ffd166', hit: '#57e39a', close: '#ffd166', off: '#ff6b6b', absent: '#6b7385' } as const;

/** How big and faint a silhouette starts (a fraction of life size and of full opacity). */
export const START_SCALE = 0.35;
export const START_ALPHA = 0.15;
export const ARRIVED_ALPHA = 0.55;

/** Bones drawn but not scored (hips, the head's line). */
const EXTRA: Record<BodyMode, readonly (readonly [BodyJoint, BodyJoint])[]> = {
  full: [
    ['leftHip', 'rightHip'],
    ['neck', 'nose'],
  ],
  upper: [['neck', 'nose']],
};

/** How far along its approach a silhouette is: 0 when it appears, 1 at its arrival. */
export const approach = (untilMs: number, visibleMs: number) => Math.min(1, Math.max(0, 1 - untilMs / Math.max(1, visibleMs)));

/**
 * A silhouette's points, as drawn: the pose at the player's proportions, its neck on `neck` (the
 * player's, or the mode's default), scaled about the box's middle by how far along it is.
 */
export function silhouettePoints(pose: number, mode: BodyMode, prop: Proportions = STANDARD, neck: { x: number; y: number } | null = null, progress = 1): Points | null {
  const t = targetsFor(POSES[pose]!, mode);
  if (!t) return null;
  const base = figure(t, mode, prop);
  const want = neck ?? (mode === 'upper' ? ANCHOR.upper : null);
  const [nx, ny] = base.neck!;
  const dx = want ? want.x - nx : 0;
  const dy = want ? want.y - ny : 0;
  const k = START_SCALE + (1 - START_SCALE) * progress;
  const out: Points = {};
  for (const [j, [x, y]] of Object.entries(base) as [BodyJoint, [number, number]][]) out[j] = [0.5 + (x + dx - 0.5) * k, 0.5 + (y + dy - 0.5) * k];
  return out;
}

/** Draws a silhouette (mirrored, as the wireframe is). `grades`: each scored feature's verdict, in `MODE_FEATURES[mode]` order. */
export function drawSilhouette(ctx: CanvasRenderingContext2D, pts: Points, mode: BodyMode, o: { progress: number; grades?: FeatureGrade[] | null }) {
  const { width: w, height: h } = ctx.canvas;
  const scale = Math.max(1, w / 360);
  const p = (j: BodyJoint): [number, number] | null => {
    const v = pts[j];
    return v ? [(1 - v[0]) * w, v[1] * h] : null;
  };
  const color = new Map<Feature, string>();
  MODE_FEATURES[mode].forEach((f, i) => color.set(f, o.grades?.[i] ? SIL_COLORS[o.grades[i]!] : SIL_COLORS.body));
  ctx.save();
  ctx.globalAlpha = o.grades ? 0.85 : START_ALPHA + (ARRIVED_ALPHA - START_ALPHA) * o.progress;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const k = START_SCALE + (1 - START_SCALE) * o.progress;
  ctx.lineWidth = 16 * scale * k;
  const line = (a: BodyJoint, b: BodyJoint, c: string) => {
    const pa = p(a);
    const pb = p(b);
    if (!pa || !pb) return;
    ctx.strokeStyle = c;
    ctx.beginPath();
    ctx.moveTo(...pa);
    ctx.lineTo(...pb);
    ctx.stroke();
  };
  for (const [a, b] of EXTRA[mode]) line(a, b, SIL_COLORS.body);
  for (const f of MODE_FEATURES[mode]) line(FEATURE_BONES[f][0], FEATURE_BONES[f][1], color.get(f)!);
  const nose = p('nose');
  if (nose) {
    ctx.fillStyle = SIL_COLORS.body;
    ctx.beginPath();
    ctx.arc(nose[0], nose[1], 26 * scale * k, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
