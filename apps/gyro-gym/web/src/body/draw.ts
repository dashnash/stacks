import { BODY_BONES, mirrored, type BodyFrame } from '@stacks/native';

export type Show = 'skeleton' | 'outline' | 'both';

/**
 * Draws a frame as a mirror shows it (the player's left hand on the left) on a canvas that has the
 * picture's 9:16 shape. When the frame isn't tracked, everything fades rather than guessing.
 */
export function drawBody(ctx: CanvasRenderingContext2D, frame: BodyFrame | null, show: Show, tracked: boolean) {
  const { width: w, height: h } = ctx.canvas;
  ctx.clearRect(0, 0, w, h);
  if (!frame || frame.people === 0) return;
  const f = mirrored(frame);
  ctx.globalAlpha = tracked ? 1 : 0.3;
  if (show !== 'skeleton' && f.outline?.length) {
    ctx.beginPath();
    f.outline.forEach(([x, y], i) => (i ? ctx.lineTo(x * w, y * h) : ctx.moveTo(x * w, y * h)));
    ctx.closePath();
    ctx.fillStyle = 'rgba(77, 208, 255, 0.15)';
    ctx.strokeStyle = '#4dd0ff';
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
  }
  if (show !== 'outline') {
    ctx.strokeStyle = '#f4f7f2';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [a, b] of BODY_BONES) {
      const p = f.joints[a];
      const q = f.joints[b];
      if (!p || !q) continue;
      ctx.moveTo(p.x * w, p.y * h);
      ctx.lineTo(q.x * w, q.y * h);
    }
    ctx.stroke();
    for (const p of Object.values(f.joints)) {
      if (!p) continue;
      ctx.fillStyle = p.c >= 0.5 ? '#c6ff3d' : '#ffb84d';
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}
