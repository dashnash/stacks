import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BODY_BONES,
  BODY_JOINTS,
  BODY_LIMITS,
  BodyDegrade,
  bodyArgs,
  DEGRADE,
  FAKE_POSES,
  fakeBody,
  fakeOutline,
  fakePosePoints,
  getNative,
  installFakeNative,
  isTracked,
  mirrored,
  NativeError,
  requiredJoints,
  type BodyFrame,
  type BodyStats,
} from '../src/index';

const root = join(__dirname, '../../..');
const protocol = JSON.parse(readFileSync(join(root, 'native/protocol/v1.json'), 'utf8'));
const body = protocol.events.body;
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A clock and one interval timer, stepped by hand. */
function clock() {
  let t = 1_000_000;
  const timers = new Map<number, { fn: () => void; ms: number; at: number }>();
  let id = 0;
  return {
    now: () => t,
    setInterval: (fn: () => void, ms: number) => {
      timers.set(++id, { fn, ms, at: t + ms });
      return id;
    },
    clearInterval: (i: unknown) => void timers.delete(i as number),
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        const next = [...timers.values()].sort((a, b) => a.at - b.at)[0];
        if (!next || next.at > end) break;
        t = next.at;
        next.at += next.ms;
        next.fn();
      }
      t = end;
    },
  };
}

function page(handlers: Parameters<typeof installFakeNative>[0]) {
  const g: Record<string, unknown> = {};
  const fake = installFakeNative(handlers, g);
  return { g, fake, n: getNative(g) };
}

describe('body tracking in the protocol file', () => {
  it('is three app calls behind the sensitive "body" capability', () => {
    for (const name of ['body.requestPermission', 'body.start', 'body.stop']) {
      expect(protocol.calls[name], name).toMatchObject({
        origins: 'app',
        capability: 'body',
      });
    }
    expect(protocol.calls['body.start'].result.size).toEqual({
      w: 720,
      h: 1280,
    });
  });

  it('names the same joints, required sets, degrade table and limits as this package', () => {
    expect(body.joints).toEqual([...BODY_JOINTS]);
    expect(body.required.full).toEqual(requiredJoints('full'));
    expect(body.required.upper).toEqual(requiredJoints('upper'));
    expect(body.degrade).toEqual(DEGRADE);
    expect([body.maxFrameBytes, body.maxFramesPerBatch, body.recoverSeconds]).toEqual([BODY_LIMITS.maxFrameBytes, BODY_LIMITS.maxFramesPerBatch, BODY_LIMITS.recoverSeconds]);
    for (const [a, b] of BODY_BONES) (expect(BODY_JOINTS).toContain(a), expect(BODY_JOINTS).toContain(b));
  });

  it('carries no picture: frames and stats hold only their listed keys, and numbers in range', () => {
    const { frames, stats } = body.example as {
      frames: BodyFrame[];
      stats: BodyStats;
    };
    expect(Object.keys(body.example).every((k) => body.batchKeys.includes(k))).toBe(true);
    expect(Object.keys(body.end)).toEqual(['end']);
    for (const f of frames) {
      expect(
        Object.keys(f).every((k) => body.frameKeys.includes(k)),
        JSON.stringify(Object.keys(f)),
      ).toBe(true);
      for (const [name, p] of Object.entries(f.joints)) {
        expect(BODY_JOINTS).toContain(name);
        expect(Object.keys(p!).sort()).toEqual(['c', 'x', 'y']);
        for (const v of [p!.x, p!.y, p!.c]) expect(v >= 0 && v <= 1).toBe(true);
      }
      for (const pt of f.outline ?? []) expect(pt.length === 2 && pt.every((v) => typeof v === 'number' && v >= 0 && v <= 1)).toBe(true);
      expect(JSON.stringify(f).length).toBeLessThanOrEqual(body.maxFrameBytes);
    }
    expect(Object.keys(stats).sort()).toEqual([...body.statsKeys].sort());
  });

  it("has no image output or encoding in the app's body tracking code", () => {
    const dir = join(root, 'native/ios/App');
    const files = readdirSync(dir).filter((f) => /^Body.*\.swift$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    const banned = /AVCapturePhotoOutput|AVCaptureMovieFileOutput|AVAssetWriter|jpegData|pngData|CGImageDestination|UIImageWriteToSavedPhotosAlbum|PHPhotoLibrary|\.write\(to:/;
    for (const f of files) expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(banned);
  });
});

describe('bodyArgs', () => {
  it('applies the defaults and clamps the app uses', () => {
    expect(bodyArgs()).toEqual({
      mode: 'full',
      outline: false,
      outlinePoints: 64,
      hz: 30,
      minConfidence: 0.3,
      camera: 'front',
      preview: 'full',
    });
    expect(
      bodyArgs({
        hz: 60,
        outlinePoints: 4,
        minConfidence: 2,
        mode: 'upper',
        outline: true,
        preview: 'inset',
        prompt: 'x'.repeat(200),
      }),
    ).toEqual({
      mode: 'upper',
      outline: true,
      outlinePoints: 16,
      hz: 30,
      minConfidence: 0.9,
      camera: 'front',
      preview: 'inset',
      prompt: 'x'.repeat(120),
    });
    expect(bodyArgs({ hz: 1, outlinePoints: 999 })).toMatchObject({
      hz: 10,
      outlinePoints: 128,
    });
  });
});

describe('native.body', () => {
  it('is unsupported in a browser and in an app without it, and says so', async () => {
    for (const g of [
      {},
      (() => {
        const p: Record<string, unknown> = {};
        installFakeNative({ 'motion.start': () => ({ channel: 'm', hz: 60 }) }, p);
        return p;
      })(),
    ]) {
      const n = getNative(g);
      expect(n.body.available).toBe(false);
      await expect(n.body.requestPermission()).resolves.toBe('unsupported');
      const errors: NativeError[] = [];
      const stop = n.body.start({ onError: (e) => errors.push(e) }, () => {});
      expect(stop.source).toBe('none');
      await expect(stop.ready).rejects.toMatchObject({ code: 'unsupported' });
      expect(errors.map((e) => e.code)).toEqual(['unsupported']);
      stop();
    }
  });

  it("streams the protocol's frames and stats from the channel, then stops it", async () => {
    const { n, fake } = page({
      'body.start': () => ({ ...protocol.calls['body.start'].result }),
      'body.stop': () => ({}),
    });
    expect(n.body.available).toBe(true);
    const frames: BodyFrame[] = [];
    const stats: BodyStats[] = [];
    const stop = n.body.start({ mode: 'upper', outline: true, hz: 99, onStats: (s) => stats.push(s) }, (f) => frames.push(f));
    expect(stop.source).toBe('native');
    await expect(stop.ready).resolves.toEqual({
      hz: 30,
      size: { w: 720, h: 1280 },
      camera: 'front',
    });
    expect(fake.log[0]).toEqual({
      name: 'body.start',
      args: {
        mode: 'upper',
        outline: true,
        outlinePoints: 64,
        hz: 30,
        minConfidence: 0.3,
        camera: 'front',
        preview: 'full',
      },
    });
    fake.emit('body-1', body.example);
    fake.emit('elsewhere', body.example);
    expect(frames).toEqual(body.example.frames);
    expect(stats).toEqual([body.example.stats]);
    stop();
    fake.emit('body-1', body.example);
    expect(frames).toHaveLength(1);
    await tick();
    expect(fake.log.at(-1)).toEqual({
      name: 'body.stop',
      args: { channel: 'body-1' },
    });
  });

  it('reports Stop in the app as cancelled, and sends nothing after it', async () => {
    const { n, fake } = page({
      'body.start': () => ({ ...protocol.calls['body.start'].result }),
      'body.stop': () => ({}),
    });
    const errors: NativeError[] = [];
    const frames: BodyFrame[] = [];
    const stop = n.body.start({ onError: (e) => errors.push(e) }, (f) => frames.push(f));
    await stop.ready;
    fake.emit('body-1', body.end);
    fake.emit('body-1', body.example);
    expect(errors.map((e) => [e.code, e.message])).toEqual([['cancelled', 'Stopped']]);
    expect(frames).toEqual([]);
    stop();
    await tick();
    expect(fake.log.map((l) => l.name)).toEqual(['body.start']); // the app had already stopped
  });

  it("passes the app's refusals through: forbidden (undeclared, camera off) and failed (busy)", async () => {
    for (const [code, message] of [
      ['forbidden', 'This app hasn\'t declared "body"'],
      ['forbidden', 'Camera access is off for DashyHQ: turn it on in Settings'],
      ['failed', 'The camera is in use'],
    ] as const) {
      const { n } = page({
        'body.start': () => {
          throw new NativeError(code, message);
        },
      });
      const errors: NativeError[] = [];
      const stop = n.body.start({ onError: (e) => errors.push(e) }, () => {});
      await expect(stop.ready).rejects.toMatchObject({ code, message });
      expect(errors[0]).toBeInstanceOf(NativeError);
    }
  });

  it('stops a stream that was stopped before it started', async () => {
    const { n, fake } = page({
      'body.start': () => ({ ...protocol.calls['body.start'].result }),
      'body.stop': () => ({}),
    });
    const stop = n.body.start({}, () => {});
    stop();
    await stop.ready;
    await tick();
    expect(fake.log.map((l) => l.name)).toEqual(['body.start', 'body.stop']);
  });
});

describe('reading frames', () => {
  const frame = (names: string[]): BodyFrame => ({
    t: 0,
    ms: 0,
    size: { w: 720, h: 1280 },
    people: 1,
    joints: Object.fromEntries(names.map((n) => [n, { x: 0.5, y: 0.5, c: 0.9 }])),
  });

  it('counts tracked as three quarters of the required joints: 9 of 12 standing, 5 of 6 seated', () => {
    const arms = requiredJoints('upper');
    expect(arms).not.toContain('leftHip');
    expect(isTracked(frame(arms), 'upper')).toBe(true);
    expect(isTracked(frame(arms.slice(1)), 'upper')).toBe(true);
    expect(isTracked(frame(arms.slice(2)), 'upper')).toBe(false);
    const all = requiredJoints('full');
    expect(isTracked(frame(all.slice(3)), 'full')).toBe(true);
    expect(isTracked(frame(all.slice(4)), 'full')).toBe(false);
    expect(isTracked(frame(arms), 'full')).toBe(false); // seated framing isn't a standing pose
  });

  it('mirrors for drawing: x flips, left and right swap, the outline stays clockwise', () => {
    const f: BodyFrame = {
      ...frame([]),
      joints: { leftWrist: { x: 0.8, y: 0.4, c: 0.5 } },
      outline: [
        [0.1, 0.1],
        [0.9, 0.1],
        [0.5, 0.9],
      ],
    };
    const m = mirrored(f);
    expect(m.joints.leftWrist).toBeUndefined();
    expect(m.joints.rightWrist).toEqual({
      x: 0.19999999999999996,
      y: 0.4,
      c: 0.5,
    });
    expect(mirrored({ ...f, joints: { nose: { x: 0.3, y: 0.1, c: 1 } } }).joints.nose!.x).toBeCloseTo(0.7);
    expect(m.outline).toEqual([
      [0.5, 0.9],
      [0.09999999999999998, 0.1],
      [0.9, 0.1],
    ]);
    const area = (o: [number, number][]) => o.reduce((s, [x, y], i) => s + x * o[(i + 1) % o.length]![1] - o[(i + 1) % o.length]![0] * y, 0);
    expect(Math.sign(area(m.outline!))).toBe(Math.sign(area(f.outline!)));
    expect(f.joints.leftWrist!.x).toBe(0.8); // untouched
  });
});

describe('BodyDegrade', () => {
  it('rises at once and falls one step after 30 s cooler', () => {
    const d = new BodyDegrade();
    expect(d.update('nominal', 0)).toBe(0);
    expect(d.update('critical', 1)).toBe(3);
    expect(d.applied(30)).toEqual({ hz: 15, outlineEvery: 0 });
    expect(d.update('nominal', 2)).toBe(3);
    expect(d.update('nominal', 31)).toBe(3);
    expect(d.update('nominal', 32)).toBe(2);
    expect(d.applied(30)).toEqual({ hz: 30, outlineEvery: 0 });
    expect(d.update('nominal', 61)).toBe(2);
    expect(d.update('nominal', 62)).toBe(1);
    expect(d.applied(20)).toEqual({ hz: 20, outlineEvery: 2 });
    expect(d.update('serious', 63)).toBe(2); // warmer again: straight back up
    expect(d.update('fair', 64)).toBe(2);
    expect(d.update('fair', 94)).toBe(1);
    expect(d.update('fair', 200)).toBe(1); // fair holds level 1
  });
});

describe('fakeBody', () => {
  function run(opts: Parameters<ReturnType<typeof getNative>['body']['start']>[0] = {}) {
    const c = clock();
    const fb = fakeBody({
      now: c.now,
      setInterval: c.setInterval,
      clearInterval: c.clearInterval,
    });
    const { n } = page({ ...fb.handlers });
    const frames: BodyFrame[] = [];
    const stats: BodyStats[] = [];
    const errors: NativeError[] = [];
    const stop = n.body.start(
      {
        onStats: (s) => stats.push(s),
        onError: (e) => errors.push(e),
        ...opts,
      },
      (f) => frames.push(f),
    );
    return { c, fb, n, frames, stats, errors, stop };
  }

  it('streams a synthetic T-pose at the asked rate, with stats once a second', async () => {
    const r = run({ hz: 30 });
    await r.stop.ready;
    r.c.advance(2000);
    expect(r.frames.length).toBeGreaterThanOrEqual(59);
    expect(r.frames.length).toBeLessThanOrEqual(61);
    const f = r.frames.at(-1)!;
    expect(Object.keys(f.joints)).toEqual([...BODY_JOINTS]);
    expect(f.joints.leftWrist!.x).toBeGreaterThan(f.joints.rightWrist!.x); // unmirrored: their left is on the right
    expect(f.outline).toBeUndefined();
    expect(r.stats).toHaveLength(2);
    expect(r.stats[1]).toMatchObject({
      state: 'running',
      hz: 30,
      level: 0,
      thermal: 'nominal',
      outline: false,
      processed: 30,
    });
    expect(r.stats[1]!.tracked).toBeGreaterThanOrEqual(29);
    expect(r.stats.every((st) => st.tracked <= st.processed)).toBe(true);
    r.fb.thermal('critical');
    r.c.advance(3000);
    expect(r.stats.at(-1)).toMatchObject({ hz: 15, processed: 15 });
    expect(r.stats.at(-1)!.tracked).toBeGreaterThanOrEqual(14);
    expect(r.stats.every((st) => st.tracked <= st.processed)).toBe(true);
  });

  it('drops the right wrist one frame in three when seated, and sends nobody as no joints', async () => {
    const r = run({ mode: 'upper', outline: true });
    await r.stop.ready;
    r.fb.pose('seatedWristDrop');
    r.c.advance(1000);
    const recent = r.frames.slice(-30);
    expect(recent.every((f) => !f.joints.leftHip && !f.joints.root)).toBe(true); // seated: no waist
    expect(recent.filter((f) => !f.joints.rightWrist)).toHaveLength(10);
    expect(recent.every((f) => isTracked(f, 'upper'))).toBe(true);
    r.fb.pose('nobody');
    r.c.advance(100);
    expect(r.frames.at(-1)).toMatchObject({ people: 0, joints: {} });
    expect(r.frames.at(-1)!.outline).toBeUndefined();
  });

  it('strikes any synthetic pose with set(), absent joints left out, until pose() again', async () => {
    const c = clock();
    const fb = fakeBody({ wobble: true, now: c.now, setInterval: c.setInterval, clearInterval: c.clearInterval });
    const { n } = page({ ...fb.handlers });
    const frames: BodyFrame[] = [];
    await n.body.start({ mode: 'upper' }, (f) => frames.push(f)).ready;
    fb.set({ neck: [0.5, 0.3], leftShoulder: [0.6, 0.32], rightShoulder: [0.4, 0.32], leftWrist: [0.7, 0.1], rightWrist: [1.2, 0.5] });
    c.advance(5000); // past wobble's 3 s: a set pose still holds, unswayed
    const f = frames.at(-1)!;
    expect(Object.keys(f.joints).sort()).toEqual(['leftShoulder', 'leftWrist', 'neck', 'rightShoulder', 'rightWrist']);
    expect(f.joints.leftWrist).toMatchObject({ x: 0.7, y: 0.1 });
    expect(f.joints.rightWrist!.x).toBe(1); // clamped into the picture
    expect(f.people).toBe(1);
    expect(fb.currentPose).toBe('custom');
    fb.set({});
    c.advance(100);
    expect(frames.at(-1)).toMatchObject({ people: 0, joints: {} });
    fb.pose('armsUp');
    c.advance(100);
    expect(Object.keys(frames.at(-1)!.joints)).toHaveLength(BODY_JOINTS.length);
    expect(fb.currentPose).toBe('armsUp');
    // set() copies the points: changing the caller's arrays later changes nothing.
    const mine: [number, number] = [0.5, 0.5];
    fb.set({ neck: mine });
    mine[0] = 0.9;
    c.advance(100);
    expect(frames.at(-1)!.joints.neck!.x).toBe(0.5);
  });

  it('draws an outline of the asked points around the joints, clockwise and inside the picture', async () => {
    const r = run({ outline: true, outlinePoints: 48 });
    await r.stop.ready;
    r.c.advance(200);
    const o = r.frames.at(-1)!.outline!;
    expect(o).toHaveLength(48);
    expect(o.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1)).toBe(true);
    // Shoelace with y down: positive is clockwise on screen.
    const area = o.reduce((s, [x, y], i) => s + x * o[(i + 1) % o.length]![1] - o[(i + 1) % o.length]![0] * y, 0);
    expect(area).toBeGreaterThan(0);
  });

  it('keeps every frame under 4 KB, even with every joint and 128 outline points', () => {
    const pts = fakePosePoints('tPose', 0, 1);
    const joints = Object.fromEntries(BODY_JOINTS.map((n) => [n, { x: 0.123, y: 0.456, c: 0.78 }]));
    const outline = fakeOutline(Object.values(pts) as [number, number][], 128).map(([x, y]) => [x + 0.0001, y + 0.0001].map((v) => Math.min(0.999, Math.round(v * 1000) / 1000)));
    const frame = {
      t: 1234.567,
      ms: 123.4,
      size: { w: 720, h: 1280 },
      people: 3,
      joints,
      outline,
    };
    expect(outline).toHaveLength(128);
    expect(JSON.stringify(frame).length).toBeLessThan(BODY_LIMITS.maxFrameBytes);
  });

  it('degrades by the table as it heats, and recovers', async () => {
    const r = run({ outline: true });
    await r.stop.ready;
    r.c.advance(1000);
    expect(r.stats.at(-1)).toMatchObject({ level: 0, hz: 30, outline: true });
    r.fb.thermal('fair');
    r.c.advance(1000);
    expect(r.stats.at(-1)).toMatchObject({
      level: 1,
      thermal: 'fair',
      outline: true,
    });
    const fair = r.frames.slice(-20);
    expect(fair.filter((f) => f.outline).length).toBe(10); // every other frame
    r.fb.thermal('critical');
    r.c.advance(1000);
    expect(r.stats.at(-1)).toMatchObject({ level: 3, hz: 15, outline: false });
    expect(r.frames.slice(-10).every((f) => !f.outline)).toBe(true);
    r.fb.thermal('nominal');
    r.c.advance(31_000);
    expect(r.stats.at(-1)!.level).toBe(2);
  });

  it('can be refused, stopped by the person, and only uses the front camera', async () => {
    const r = run();
    await r.stop.ready;
    r.fb.stopByUser();
    expect(r.errors.map((e) => e.code)).toEqual(['cancelled']);
    expect(r.fb.running).toBe(false);

    r.fb.deny();
    await expect(r.n.body.requestPermission()).resolves.toBe('denied');
    await expect(r.n.body.start({}, () => {}).ready).rejects.toMatchObject({
      code: 'forbidden',
    });
    r.fb.deny(false);
    await expect(r.n.body.requestPermission()).resolves.toBe('granted');
    await expect(r.n.body.start({ camera: 'back' }, () => {}).ready).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('starts each stream cool, and a refused start still ends the running one, as the app does', async () => {
    const r = run({ outline: true });
    await r.stop.ready;
    r.fb.thermal('serious');
    r.c.advance(100_000);
    r.fb.thermal('nominal');
    r.c.advance(1000);
    expect(r.stats.at(-1)!.level).toBe(2); // cooling, not yet 30 s
    const stats: BodyStats[] = [];
    await r.n.body.start({ outline: true, onStats: (s) => stats.push(s) }, () => {}).ready;
    r.c.advance(1100);
    expect(stats.at(-1)).toMatchObject({ level: 0, outline: true }); // the old stream's clock doesn't carry over
    r.fb.deny();
    await expect(r.n.body.start({}, () => {}).ready).rejects.toMatchObject({ code: 'forbidden' });
    expect(r.fb.running).toBe(false);
  });

  it('sends at most a batch of frames after a long stall', async () => {
    let t = 0;
    let tick: (() => void) | null = null;
    const fb = fakeBody({ now: () => t, setInterval: (fn) => ((tick = fn), 1), clearInterval: () => (tick = null) });
    const { n } = page({ ...fb.handlers });
    const frames: BodyFrame[] = [];
    await n.body.start({ outline: true }, (f) => frames.push(f)).ready;
    t = 600_000; // ten minutes with no timer
    tick!();
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.length).toBeLessThanOrEqual(BODY_LIMITS.maxFramesPerBatch);
  });

  it('runs one stream per page: a second start ends the first', async () => {
    const r = run();
    await r.stop.ready;
    const second: BodyFrame[] = [];
    const s2 = r.n.body.start({}, (f) => second.push(f));
    await s2.ready;
    const before = r.frames.length;
    r.c.advance(500);
    expect(r.frames.length).toBe(before);
    expect(second.length).toBeGreaterThan(10);
  });

  it('has every pose, moves when dragged, and wobbles through poses when untouched', async () => {
    for (const p of FAKE_POSES) expect(typeof fakePosePoints(p, 0, 1)).toBe('object');
    const c = clock();
    const fb = fakeBody({
      wobble: true,
      now: c.now,
      setInterval: c.setInterval,
      clearInterval: c.clearInterval,
    });
    const { n } = page({ ...fb.handlers });
    const frames: BodyFrame[] = [];
    await n.body.start({}, (f) => frames.push(f)).ready;
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      c.advance(1000);
      seen.add(fb.currentPose);
    }
    expect(seen.size).toBeGreaterThanOrEqual(3);
    fb.pose('armsUp');
    c.advance(100);
    const x0 = frames.at(-1)!.joints.nose!.x;
    fb.move(0.1, 0);
    c.advance(100);
    expect(frames.at(-1)!.joints.nose!.x).toBeCloseTo(x0 + 0.1, 3);
    expect(fb.currentPose).toBe('armsUp');
  });
});
