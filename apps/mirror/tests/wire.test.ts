import { describe, expect, it } from 'vitest';
import { BODY_JOINTS, FAKE_POSES, fakeBody, isTracked, type BodyBatch, type BodyFrame, type FakePose } from '@stacks/native';
import { pack, unpack, validInput } from '../game/wire';
import { ClockSync, CLOCK_WINDOW_MS, latencyParts, percentile } from '../game/clock';

function frameOf(pose: FakePose, outlinePoints = 64, mode: 'full' | 'upper' = 'full'): BodyFrame | null {
  let t = 0;
  let tick: (() => void) | null = null;
  const fb = fakeBody({ now: () => t, setInterval: (fn) => ((tick = fn), 1), clearInterval: () => {} });
  fb.pose(pose);
  let got: BodyFrame | null = null;
  fb.handlers['body.start']({ mode, outline: true, outlinePoints }, { emit: (_c, b) => (got = (b as BodyBatch).frames?.at(-1) ?? got) });
  // seatedWristDrop drops the wrist one frame in three: take several and keep the last.
  for (let i = 1; i <= 7; i++) {
    t = i * 34;
    tick!();
  }
  fb.stop();
  return got;
}

describe('pack and unpack', () => {
  it.each(FAKE_POSES)('round-trips %s within the protocol’s precision; absent joints stay absent', (pose) => {
    const f = frameOf(pose)!;
    const input = pack(f, 7, 1234.56);
    expect(validInput(input)).toBe(true);
    expect(input).toMatchObject({ s: 7, tc: 1234.6, p: f.people });
    const back = unpack(input);
    expect(Object.keys(back.joints).sort()).toEqual(Object.keys(f.joints).sort());
    for (const [name, p] of Object.entries(f.joints)) {
      expect(Math.abs(back.joints[name as keyof typeof f.joints]!.x - p!.x)).toBeLessThan(0.0011);
      expect(Math.abs(back.joints[name as keyof typeof f.joints]!.y - p!.y)).toBeLessThan(0.0011);
    }
    expect(isTracked(back, 'full')).toBe(isTracked(f, 'full'));
    expect(back.outline?.length ?? 0).toBe(f.outline?.length ?? 0);
  });

  it('keeps nobody as nobody', () => {
    const f = frameOf('nobody')!;
    const back = unpack(pack(f, 1, 0));
    expect(back.people).toBe(0);
    expect(back.joints).toEqual({});
    expect(back.outline).toBeUndefined();
  });

  it('caps the outline at 64 points', () => {
    const f = frameOf('tPose', 128)!;
    expect(f.outline).toHaveLength(128);
    expect(pack(f, 1, 0).o).toHaveLength(128); // 64 points, x and y
  });

  it('sends the largest frame under 4 KB', () => {
    const j: BodyFrame['joints'] = {};
    for (const n of BODY_JOINTS) j[n] = { x: 0.999, y: 0.999, c: 1 };
    const big = pack({ t: 0, ms: 0, size: { w: 720, h: 1280 }, people: 9, joints: j, outline: Array.from({ length: 128 }, () => [0.999, 0.999] as [number, number]) }, 999_999, 9_999_999.9);
    expect(JSON.stringify(big).length).toBeLessThan(800);
  });
});

describe('ClockSync', () => {
  it('keeps the fastest exchange, and the true offset is within its bound', () => {
    const trueOffset = 5000; // server = local + 5000
    const c = new ClockSync();
    // Asymmetric paths: out slow, back fast, and the reverse.
    const exchange = (at: number, up: number, down: number) => c.add(at, at + up + trueOffset, at + up + down);
    exchange(0, 40, 10);
    exchange(200, 8, 30);
    exchange(400, 12, 9); // the fastest: rtt 21
    exchange(600, 60, 60);
    expect(c.rtt).toBe(21);
    expect(c.bound).toBe(10.5);
    expect(Math.abs(c.offset! - trueOffset)).toBeLessThanOrEqual(c.bound!);
    expect(c.toServer(1000)).toBeCloseTo(1000 + c.offset!, 6);
  });

  it('forgets samples older than the window, but never the last one', () => {
    const c = new ClockSync();
    c.add(0, 100, 10); // rtt 10
    c.add(CLOCK_WINDOW_MS + 100, 200, CLOCK_WINDOW_MS + 150); // rtt 50
    expect(c.rtt).toBe(50);
    const d = new ClockSync();
    d.add(0, 100, 10);
    expect(d.rtt).toBe(10);
  });

  it('ignores nonsense', () => {
    const c = new ClockSync();
    c.add(NaN, 1, 2);
    c.add(10, 1, 5); // ping from the future
    expect(c.offset).toBeNull();
    expect(c.toServer(1)).toBeNull();
  });
});

describe('latency', () => {
  it('splits capture to draw into its parts', () => {
    expect(latencyParts({ tc: 1000, at: 1100 }, 1150, 60)).toEqual({ total: 150, onPhone: 60, toServer: 40, toDraw: 50 });
    expect(latencyParts({ tc: 1000, at: 1100 }, 1150, null)).toEqual({ total: 150, onPhone: null, toServer: 100, toDraw: 50 });
  });

  it('nearest-rank percentiles', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 95)).toBe(95);
  });
});
