import type { BodyFrame, BodyJoint } from '@stacks/native';
import type { Hand, Signals } from '../game/signals';

/** A frame as the phone would send it, from synthetic points (0-1, unmirrored). */
export function frameOf(points: Partial<Record<BodyJoint, [number, number]>>, people?: number): BodyFrame {
  const joints: BodyFrame['joints'] = {};
  for (const [k, [x, y]] of Object.entries(points)) joints[k as BodyJoint] = { x, y, c: 0.9 };
  return { t: 0, ms: 0, size: { w: 720, h: 1280 }, people: people ?? (Object.keys(joints).length ? 1 : 0), joints };
}

const hand = (h: Partial<Hand> = {}): Hand => ({ present: true, known: true, x: 0, h: 0, v: 0, missingMs: 0, ...h });

/** Signals by hand, for the gesture tests. */
export function sig(L: Partial<Hand> = {}, R: Partial<Hand> = {}, more: Partial<Signals> = {}): Signals {
  const l = hand({ x: -0.8, ...L });
  const r = hand({ x: 0.8, ...R });
  return {
    tc: 0,
    seen: true,
    people: 1,
    u: 150,
    origin: { x: 360, y: 400 },
    L: l,
    R: r,
    spread: Math.abs(l.x - r.x),
    meanH: (l.h + r.h) / 2,
    energy: l.v + r.v,
    sway: 0,
    lagMs: 50,
    topOut: false,
    ...more,
  };
}
