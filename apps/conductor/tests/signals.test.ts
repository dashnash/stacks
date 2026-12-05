import { describe, expect, it } from 'vitest';
import type { BodyJoint } from '@stacks/native';
import { HOLD_MS, OneEuro, SignalTracker } from '../game/signals';
import { rng } from '../web/src/particles';
import { frameOf } from './helpers';

type Pts = Partial<Record<BodyJoint, [number, number]>>;
// Shoulders 144 px apart (0.2 of 720) at y 0.25 (320 px): u = 144, origin (360, 320).
const SH: Pts = { leftShoulder: [0.6, 0.25], rightShoulder: [0.4, 0.25] };
/** A wrist at mirrored x and height h, body units (u = 144), back to picture fractions. */
const at = (x: number, h: number): [number, number] => [(360 - x * 144) / 720, (320 - h * 144) / 1280];

describe('signals from joints', () => {
  it('measures in body units from the shoulders, with x mirrored (the player’s left hand on the screen’s left)', () => {
    const t = new SignalTracker('upper');
    const s = t.update(frameOf({ ...SH, leftWrist: at(-1, 0.5), rightWrist: at(2, -1) }), 0);
    expect(s.seen).toBe(true);
    expect(s.u).toBeCloseTo(144, 5);
    // In the picture (unmirrored) the left wrist is right of centre; on the screen it is left.
    expect(at(-1, 0.5)[0]).toBeGreaterThan(0.5);
    expect(s.L.x).toBeCloseTo(-1, 5);
    expect(s.L.h).toBeCloseTo(0.5, 5);
    expect(s.R.x).toBeCloseTo(2, 5);
    expect(s.R.h).toBeCloseTo(-1, 5);
    expect(s.spread).toBeCloseTo(3, 5);
    expect(s.meanH).toBeCloseTo(-0.25, 5);
  });

  it('doesn’t depend on distance: a smaller body gives the same signals', () => {
    const near = new SignalTracker('upper').update(frameOf({ ...SH, leftWrist: at(-1, 1) }), 0);
    const far = new SignalTracker('upper').update(
      frameOf({ leftShoulder: [0.55, 0.25], rightShoulder: [0.45, 0.25], leftWrist: [(360 + 72) / 720, (320 - 72) / 1280] }),
      0,
    );
    expect(far.u).toBeCloseTo(72, 5);
    expect(far.L.x).toBeCloseTo(near.L.x, 5);
    expect(far.L.h).toBeCloseTo(near.L.h, 5);
  });

  it('takes speed from capture times, so late arrivals don’t look like movement', () => {
    const steady = new SignalTracker('upper');
    let last = steady.update(frameOf({ ...SH, rightWrist: at(0, 0) }), 0);
    // 1 body unit per second, frames captured every 33 ms (when they arrive doesn't matter here).
    for (let n = 1; n <= 30; n++) last = steady.update(frameOf({ ...SH, rightWrist: at(n / 30, 0) }), n * 33.33);
    expect(last.R.v).toBeGreaterThan(0.85);
    expect(last.R.v).toBeLessThan(1.15);
  });

  it('holds a wrist missing for up to 150 ms, then marks it absent; back, it starts where it is', () => {
    const t = new SignalTracker('upper');
    for (let n = 0; n < 10; n++) t.update(frameOf({ ...SH, rightWrist: at(1, 1) }), n * 33);
    let s = t.update(frameOf(SH), 330 + 66);
    expect(s.R.present).toBe(true);
    expect(s.R.h).toBeCloseTo(1, 2);
    s = t.update(frameOf(SH), 297 + HOLD_MS);
    expect(s.R.present).toBe(true);
    s = t.update(frameOf(SH), 297 + HOLD_MS + 1);
    expect(s.R.present).toBe(false);
    expect(s.R.missingMs).toBe(HOLD_MS + 1);
    s = t.update(frameOf({ ...SH, rightWrist: at(-1, -1) }), 600);
    expect(s.R.present).toBe(true);
    expect(s.R.x).toBeCloseTo(-1, 5); // no glide from the old place
    expect(s.R.v).toBe(0);
  });

  it('a wrist missing one frame in three stays present', () => {
    const t = new SignalTracker('upper');
    let gaps = 0;
    for (let n = 0; n < 60; n++) {
      const s = t.update(frameOf(n % 3 === 0 ? SH : { ...SH, rightWrist: at(1, 0) }), n * 33.3);
      if (n > 2 && !s.R.present) gaps++;
    }
    expect(gaps).toBe(0);
  });

  it('seated, hands in the lap (wrists gone, shoulders there) is still seen; shoulders gone is not', () => {
    const t = new SignalTracker('upper');
    expect(t.update(frameOf({ ...SH, leftElbow: [0.62, 0.4], rightElbow: [0.38, 0.4] }), 0).seen).toBe(true);
    expect(t.update(frameOf({ leftShoulder: [0.6, 0.25], leftWrist: at(-1, 0) }), 33).seen).toBe(false);
    expect(t.update(frameOf({}), 66).seen).toBe(false);
  });

  it('sway: standing only, from the hips’ sideways speed', () => {
    const run = (mode: 'upper' | 'full') => {
      const t = new SignalTracker(mode);
      let s = t.update(frameOf({ ...SH, root: [0.5, 0.5] }), 0);
      for (let n = 1; n <= 60; n++) s = t.update(frameOf({ ...SH, root: [0.5 + 0.03 * Math.sin(n / 3), 0.5] }), n * 33.3);
      return s.sway;
    };
    expect(run('full')).toBeGreaterThan(0.2);
    expect(run('upper')).toBe(0);
  });

  it('flags a raised hand at the top of the picture (the framing check)', () => {
    const t = new SignalTracker('upper');
    expect(t.update(frameOf({ ...SH, leftWrist: [0.6, 0.02] }), 0).topOut).toBe(true);
    expect(t.update(frameOf({ ...SH, leftElbow: [0.62, 0.15] }), 33).topOut).toBe(true);
    expect(t.update(frameOf({ ...SH, leftWrist: [0.6, 0.2], leftElbow: [0.62, 0.22] }), 66).topOut).toBe(false);
  });
});

describe('the 1€ filter', () => {
  it('smooths a still hand: jitter of ±0.05 u comes out under 0.02 u (RMS), about a third of what went in', () => {
    const f = new OneEuro();
    const r = rng(7);
    const out: number[] = [];
    for (let n = 0; n < 300; n++) out.push(f.filter((r() * 2 - 1) * 0.05, n / 30));
    const rms = (v: number[]) => Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length);
    expect(rms(out.slice(60))).toBeLessThan(0.02);
  });

  it('barely lags a brisk hand: under 25 ms at 3 u/s', () => {
    const f = new OneEuro();
    for (let n = 0; n < 60; n++) f.filter((3 * n) / 30, n / 30);
    expect(f.lagMs).toBeLessThan(25);
  });

  it('runs on capture time: the same lag at 15 frames/s (a hot phone)', () => {
    const f = new OneEuro();
    let last = 0;
    for (let n = 0; n < 30; n++) last = f.filter((3 * n) / 15, n / 15);
    expect(f.lagMs).toBeLessThan(25);
    expect(Math.abs(last - (3 * 29) / 15)).toBeLessThan(0.15);
  });
});
