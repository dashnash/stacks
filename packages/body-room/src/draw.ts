/** Drawing a body frame on a canvas, as a mirror shows it (ported from Mirror, `docs/specs/179-mirror.md`, "Drawing"). */
import { BODY_BONES, mirrored, type BodyFrame, type BodyJoint, type BodyMode } from '@stacks/native';

export type Show = 'skeleton' | 'outline' | 'both';

/** The joints an upper-body (seated) drawing keeps: no waist or legs (Vision never sees them seated). */
const UPPER: ReadonlySet<BodyJoint> = new Set<BodyJoint>(['nose', 'leftEye', 'rightEye', 'leftEar', 'rightEar', 'neck', 'leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist']);

export const COLORS = { bone: '#4de8ff', joint: '#e9fbff', outline: '#a98bff', outlineFill: 'rgba(169, 139, 255, 0.16)' } as const;

/**
 * Draws a frame as a mirror shows it (the player's left hand on the screen's left) into a canvas
 * with the picture's 9:16 shape. `alpha` fades it when tracking is lost or frames stop: absent
 * joints are never drawn, and a bone only when both its ends are present.
 */
export function drawFigure(ctx: CanvasRenderingContext2D, frame: BodyFrame | null, opts: { show: Show; mode: BodyMode; alpha: number; outline?: [number, number][] | null }) {
  const { width: w, height: h } = ctx.canvas;
  ctx.clearRect(0, 0, w, h);
  if (!frame || frame.people === 0 || opts.alpha <= 0) return;
  const f = mirrored(frame);
  const scale = Math.max(1, w / 360);
  ctx.globalAlpha = opts.alpha;
  const outline = opts.outline === undefined ? f.outline : opts.outline ? mirrored({ ...frame, outline: opts.outline }).outline : undefined;
  if (opts.show !== 'skeleton' && outline?.length) {
    ctx.beginPath();
    outline.forEach(([x, y], i) => (i ? ctx.lineTo(x * w, y * h) : ctx.moveTo(x * w, y * h)));
    ctx.closePath();
    ctx.fillStyle = COLORS.outlineFill;
    ctx.strokeStyle = COLORS.outline;
    ctx.lineWidth = 2.5 * scale;
    ctx.lineJoin = 'round';
    ctx.fill();
    ctx.stroke();
  }
  if (opts.show !== 'outline') {
    const keep = (j: BodyJoint) => opts.mode === 'full' || UPPER.has(j);
    ctx.strokeStyle = COLORS.bone;
    ctx.lineWidth = 5 * scale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [a, b] of BODY_BONES) {
      const p = f.joints[a];
      const q = f.joints[b];
      if (!p || !q || !keep(a) || !keep(b)) continue;
      ctx.moveTo(p.x * w, p.y * h);
      ctx.lineTo(q.x * w, q.y * h);
    }
    ctx.stroke();
    ctx.fillStyle = COLORS.joint;
    for (const [name, p] of Object.entries(f.joints)) {
      if (!p || !keep(name as BodyJoint)) continue;
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, 4.5 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/** Fading: down to a quarter over 300 ms when lost, back up as fast when found. */
export const FADE_MS = 300;
export const FADED = 0.25;
/** No new frame for this long: the drawing fades and says so. */
export const STALE_MS = 500;
/** The last outline is kept this long when a frame comes without one (a warm phone sends it every other frame). */
export const OUTLINE_HOLD_MS = 100;

export function fadeStep(alpha: number, lost: boolean, dtMs: number): number {
  const step = ((1 - FADED) * dtMs) / FADE_MS;
  return lost ? Math.max(FADED, alpha - step) : Math.min(1, alpha + step);
}
