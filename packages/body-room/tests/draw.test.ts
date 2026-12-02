import { describe, expect, it } from 'vitest';
import { BODY_JOINTS, type BodyFrame } from '@stacks/native';
import { ClockSync } from '../src/clock';
import { DEFAULT_OPTS, type PhoneStats } from '../src/phone';
import { pack } from '../src/wire';
import { drawFigure, FADED, STALE_MS } from '../src/draw';
import { RunLog } from '../src/log';
import { Stage, type StageSnapshot } from '../src/stage';

/** A canvas context that records where dots and lines go. */
function recorder(w = 360, h = 640) {
  const dots: [number, number][] = [];
  const lines: [number, number, number, number][] = [];
  let from: [number, number] = [0, 0];
  const ctx = {
    canvas: { width: w, height: h },
    clearRect() {},
    beginPath() {},
    closePath() {},
    fill() {},
    stroke() {},
    moveTo(x: number, y: number) {
      from = [x, y];
    },
    lineTo(x: number, y: number) {
      lines.push([from[0], from[1], x, y]);
      from = [x, y];
    },
    arc(x: number, y: number) {
      dots.push([x, y]);
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, dots, lines };
}

const frame = (joints: BodyFrame['joints'], outline?: [number, number][]): BodyFrame => ({ t: 0, ms: 0, size: { w: 720, h: 1280 }, people: 1, joints, ...(outline ? { outline } : {}) });

describe('drawFigure', () => {
  it('draws as a mirror: the player’s left hand on the screen’s left', () => {
    const { ctx, dots } = recorder();
    // Unmirrored, the player's left wrist is on the camera picture's right.
    drawFigure(ctx, frame({ leftWrist: { x: 0.8, y: 0.5, c: 1 } }), { show: 'skeleton', mode: 'full', alpha: 1 });
    expect(dots).toHaveLength(1);
    expect(dots[0]![0]).toBeCloseTo(0.2 * 360, 6);
    expect(dots[0]![1]).toBeCloseTo(0.5 * 640, 6);
  });

  it('never draws a bone to an absent joint', () => {
    const { ctx, lines } = recorder();
    drawFigure(ctx, frame({ leftShoulder: { x: 0.6, y: 0.3, c: 1 }, leftElbow: { x: 0.7, y: 0.4, c: 1 } }), { show: 'skeleton', mode: 'full', alpha: 1 });
    expect(lines).toHaveLength(1); // shoulder-elbow; the wrist is missing, so no forearm
  });

  it('upper body leaves out the waist and legs', () => {
    const all: BodyFrame['joints'] = {};
    for (const n of BODY_JOINTS) all[n] = { x: 0.5, y: 0.5, c: 1 };
    const full = recorder();
    const upper = recorder();
    drawFigure(full.ctx, frame(all), { show: 'skeleton', mode: 'full', alpha: 1 });
    drawFigure(upper.ctx, frame(all), { show: 'skeleton', mode: 'upper', alpha: 1 });
    expect(full.dots).toHaveLength(19);
    expect(upper.dots).toHaveLength(12);
  });

  it('draws only what Show asks for', () => {
    const f = frame({ leftWrist: { x: 0.5, y: 0.5, c: 1 } }, [
      [0.1, 0.1],
      [0.9, 0.1],
      [0.5, 0.9],
    ]);
    const outlineOnly = recorder();
    drawFigure(outlineOnly.ctx, f, { show: 'outline', mode: 'upper', alpha: 1 });
    expect(outlineOnly.dots).toHaveLength(0);
    expect(outlineOnly.lines.length).toBeGreaterThan(0);
    const skeleton = recorder();
    drawFigure(skeleton.ctx, f, { show: 'skeleton', mode: 'upper', alpha: 1 });
    expect(skeleton.lines).toHaveLength(0);
    expect(skeleton.dots).toHaveLength(1);
  });

  it('draws nothing for nobody', () => {
    const { ctx, dots, lines } = recorder();
    drawFigure(ctx, { ...frame({}), people: 0 }, { show: 'both', mode: 'full', alpha: 1 });
    expect([dots.length, lines.length]).toEqual([0, 0]);
  });
});

describe('Stage', () => {
  const tracked: BodyFrame['joints'] = {};
  for (const n of ['leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist'] as const) tracked[n] = { x: 0.5, y: 0.5, c: 1 };
  const snapOf = (s: number, joints: BodyFrame['joints'], tc: number, at: number): StageSnapshot => ({ ph: 'live', opts: DEFAULT_OPTS, f: { ...pack(frame(joints), s, tc), at } });
  const phone = { bound: 4, latency: { p50: 50, p95: 60 } } as PhoneStats;

  function setup() {
    const clock = new ClockSync();
    clock.add(0, 1000, 10); // server = local + 995, ± 5
    const log = new RunLog('upper', 0);
    return { stage: new Stage(clock, () => log), log, clock };
  }

  it('measures each new frame once, on the server’s clock, with its bound', () => {
    const { stage, log } = setup();
    // Captured at server 1000, reached the server at 1080, drawn at local 100 = server 1095.
    const snap = snapOf(1, tracked, 1000, 1080);
    expect(stage.update(snap, 100, phone)).toBe(true);
    expect(stage.update(snap, 116, phone)).toBe(false); // the same frame again: not counted
    expect(log.frames).toBe(1);
    expect(stage.parts).toEqual({ total: 95, onPhone: 50, toServer: 30, toDraw: 15 });
    expect(log.latencyAll()).toMatchObject({ p50: 95, bound: 9 });
  });

  it('fades when tracking is lost, when frames stop, and when the phone isn’t live', () => {
    const { stage } = setup();
    for (let t = 0; t <= 400; t += 16) stage.update(snapOf(t, tracked, t, t), t, phone);
    expect(stage.faded).toBeNull();
    expect(stage.alpha).toBe(1);
    // A frame without enough joints: lost.
    for (let t = 416; t <= 800; t += 16) stage.update(snapOf(t, { leftWrist: { x: 0.5, y: 0.5, c: 1 } }, t, t), t, phone);
    expect(stage.faded).toBe('lost');
    expect(stage.alpha).toBe(FADED);
    // No new frame: stale.
    const last = snapOf(800, tracked, 800, 800);
    stage.update(last, 816, phone);
    stage.update(last, 816 + STALE_MS + 1, phone);
    expect(stage.faded).toBe('stale');
    stage.update({ ...last, ph: 'stopped' }, 2000, phone);
    expect(stage.faded).toBe('phone');
  });

  it('holds the last outline briefly when a frame comes without one', () => {
    const { stage } = setup();
    const o: [number, number][] = [
      [0.1, 0.1],
      [0.9, 0.1],
      [0.5, 0.9],
    ];
    const withOutline: StageSnapshot = { ph: 'live', opts: DEFAULT_OPTS, f: { ...pack(frame(tracked, o), 1, 0), at: 0 } };
    stage.update(withOutline, 0, phone);
    stage.update(snapOf(2, tracked, 30, 30), 33, phone);
    expect(stage.outline(33)).toHaveLength(3);
    expect(stage.outline(200)).toBeNull();
  });
});

describe('RunLog', () => {
  it('heads its text with the app’s title and lines, and holds no coordinates', () => {
    const log = new RunLog('full', 0, 'Shape Shift run log (#179 Phase 3)');
    log.frame(120, 8, true, 100);
    log.stats({ thermal: 'fair', level: 1, page: 30, latency: { p50: 50, p95: 60 }, vision: { p50: 15, p95: 18 }, processed: 30, tracked: 28, drops: { late: 0, outOfBuffers: 0, discontinuity: 0, other: 0, failed: 0 } } as PhoneStats, 1000);
    const text = log.text(61_000, ['Game 1: score 540']);
    const lines = text.split('\n');
    expect(lines[0]).toBe('Shape Shift run log (#179 Phase 3): 1:01 since start');
    expect(lines[2]).toBe('Game 1: score 540');
    expect(text).toMatch(/Thermal: 0:01 fair/);
    expect(text).not.toMatch(/0\.\d{3}/); // no normalised coordinates
    expect(log.path()).toEqual({ thermal: [[1, 'fair']], levels: [[1, 1]] });
    expect(log.summary(61_000)).toMatchObject({ seconds: 61, mode: 'full', frames: 1, latency: { p50: 120, bound: 8 } });
  });
});
