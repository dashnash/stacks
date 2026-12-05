import { describe, expect, it } from 'vitest';
import { Adaptive, Field, MAX_COUNT, MIN_COUNT, START_COUNT, type FieldParams } from '../web/src/particles';

const params = (over: Partial<FieldParams> = {}): FieldParams => ({ hands: [{ x: 0.3, y: 0.4, pull: 1, emit: 300, hue: 30 }], width: 0.5, glow: 1, speed: 0.5, hang: false, bright: 1, shift: 0, ...over });

describe('the field', () => {
  it('a seeded field steps the same way every time', () => {
    const a = new Field(500, 9);
    const b = new Field(500, 9);
    for (let i = 0; i < 30; i++) {
      a.step(1 / 60, params());
      b.step(1 / 60, params());
    }
    expect(Array.from(a.x.slice(0, 500))).toEqual(Array.from(b.x.slice(0, 500)));
  });

  it('a hand pulls particles toward it and emits there, in its hue', () => {
    const f = new Field(800, 3);
    const near = () => {
      let n = 0;
      for (let i = 0; i < f.count; i++) if (Math.hypot(f.x[i]! - 0.3, f.y[i]! - 0.4) < 0.15) n++;
      return n;
    };
    const before = near();
    for (let i = 0; i < 120; i++) f.step(1 / 60, params());
    expect(near()).toBeGreaterThan(before * 2);
    expect(Array.from(f.hue.slice(0, f.count)).filter((h) => h === 30).length).toBeGreaterThan(300);
  });

  it('holding still slows the particles', () => {
    const speed = (hang: boolean) => {
      const f = new Field(400, 4);
      for (let i = 0; i < 120; i++) f.step(1 / 60, params({ hang, hands: [] }));
      let s = 0;
      for (let i = 0; i < f.count; i++) s += Math.hypot(f.vx[i]!, f.vy[i]!);
      return s;
    };
    expect(speed(true)).toBeLessThan(speed(false) * 0.6);
  });
});

describe('the adaptive count', () => {
  it('halves when the p95 frame time is over 20 ms for 2 s, down to 400 at most', () => {
    const a = new Adaptive(START_COUNT, 0);
    let n: number | null = null;
    for (let t = 0; t <= 1900; t += 16) n = a.frame(25, t) ?? n;
    expect(n).toBeNull();
    for (let t = 1916; t <= 2100; t += 16) n = a.frame(25, t) ?? n;
    expect(n).toBe(750);
    for (let t = 2116; t <= 20_000; t += 16) a.frame(25, t);
    expect(a.count).toBe(MIN_COUNT);
  });

  it('grows a quarter after 5 s under 12 ms, up to 4000 at most', () => {
    const a = new Adaptive(START_COUNT, 0);
    let n: number | null = null;
    for (let t = 0; t < 4990; t += 16) n = a.frame(5, t) ?? n;
    expect(n).toBeNull();
    for (let t = 4992; t <= 5100; t += 16) n = a.frame(5, t) ?? n;
    expect(n).toBe(1875);
    for (let t = 5116; t <= 60_000; t += 16) a.frame(5, t);
    expect(a.count).toBe(MAX_COUNT);
  });

  it('holds between 12 and 20 ms', () => {
    const a = new Adaptive(START_COUNT, 0);
    for (let t = 0; t <= 20_000; t += 16) expect(a.frame(15, t)).toBeNull();
  });
});

describe('a fixed count for measuring', () => {
  it('?particles=N fixes it within 400-4000; anything else is ignored', async () => {
    const { pinnedCount } = await import('../web/src/Screen');
    expect(pinnedCount('?particles=4000')).toBe(4000);
    expect(pinnedCount('?particles=500')).toBe(500);
    expect(pinnedCount('?particles=50')).toBeNull();
    expect(pinnedCount('?particles=lots')).toBeNull();
    expect(pinnedCount('')).toBeNull();
  });
});
