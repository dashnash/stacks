import { describe, expect, it } from 'vitest';
import { playGame, type TestPlayer } from '@stacks/testing';
import { BODY_JOINTS, fakeBody, type BodyBatch, type BodyFrame } from '@stacks/native';
import game from '../game/server';
import { AWAY_MS, SCREEN_GONE_END_MS, type PhoneSnapshot, type PhoneStats, type Results, type RunSummary, type ScreenSnapshot, type ServerEvent } from '../game/protocol';
import { pack } from '../game/wire';

const ANN = 'ann@test.dev';
const BOB = 'bob@test.dev';

/** A frame from the fake: every pose is synthetic. */
function fakeFrame(pose: Parameters<ReturnType<typeof fakeBody>['pose']>[0] = 'tPose', outline = true): BodyFrame {
  let t = 0;
  let tick: (() => void) | null = null;
  const fb = fakeBody({ now: () => t, setInterval: (fn) => ((tick = fn), 1), clearInterval: () => {} });
  fb.pose(pose);
  let got: BodyFrame | null = null;
  fb.handlers['body.start']({ mode: 'full', outline, outlinePoints: 64 }, { emit: (_c, b) => (got = (b as BodyBatch).frames?.at(-1) ?? got) });
  t = 50;
  tick!();
  fb.stop();
  return got!;
}

const stats = (over: Partial<PhoneStats> = {}): PhoneStats => ({
  state: 'running',
  hz: 30,
  level: 0,
  thermal: 'nominal',
  outline: true,
  captured: 30,
  processed: 30,
  tracked: 30,
  drops: { late: 0, outOfBuffers: 0, discontinuity: 0, other: 0, failed: 0 },
  latency: { p50: 58, p95: 62 },
  vision: { p50: 17, p95: 19 },
  page: 30,
  bound: 10,
  rtt: 20,
  ...over,
});

function setup() {
  const g = playGame(game, { maxPlayers: 3 });
  const screen = g.join(ANN, { device: 'screen' }) as TestPlayer<ScreenSnapshot>;
  const phone = g.join(ANN, { device: 'phone' }) as TestPlayer<PhoneSnapshot>;
  return { g, screen, phone };
}

const events = (p: TestPlayer<unknown>) => p.events as ServerEvent[];

describe('pairing and ownership', () => {
  it('pairs one person’s screen and phone; the phone starts as starting', () => {
    const { g, screen, phone } = setup();
    g.advance(50);
    expect(screen.state!.ph).toBe('starting');
    expect(phone.state).toMatchObject({ ph: 'starting', opts: { mode: 'upper', outline: true, preview: 'inset' }, run: 0 });
  });

  it('shows none until a phone joins', () => {
    const g = playGame(game, { maxPlayers: 3 });
    const screen = g.join(ANN, { device: 'screen' }) as TestPlayer<ScreenSnapshot>;
    g.advance(50);
    expect(screen.state!.ph).toBe('none');
  });

  it('refuses someone else’s seat: told so, and sent no frames', () => {
    const { g, phone } = setup();
    const bob = g.join(BOB, { device: 'screen' }) as TestPlayer<unknown>;
    phone.event({ status: 'live' });
    phone.input(pack(fakeFrame(), 1, 100));
    g.advance(50);
    expect(events(bob)).toContainEqual({ notYours: true });
    expect(bob.state).toEqual({ t: expect.any(Number), refused: true });
    // The page gives the seat up when told (so it doesn't block Ann's phone); Bob's phone is ignored too.
    bob.leave();
    const bobPhone = g.join(BOB, { device: 'phone' }) as TestPlayer<unknown>;
    bobPhone.input(pack(fakeFrame('armsUp'), 99, 100));
    bobPhone.event({ ping: 1 });
    g.advance(50);
    expect(events(bobPhone).some((e) => 'pong' in e)).toBe(false);
  });

  it('a phone that rejoins takes the seat over', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    phone.input(pack(fakeFrame(), 5, 100));
    g.advance(50);
    expect(screen.state!.f?.s).toBe(5);
    const again = g.join(ANN, { device: 'phone' }) as TestPlayer<PhoneSnapshot>;
    again.event({ status: 'live' });
    again.input(pack(fakeFrame(), 0, 200));
    g.advance(50);
    expect(screen.state!.f?.s).toBe(0);
  });

  it('ends itself a minute after the screen goes, even while the phone tracks', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    screen.leave();
    for (let t = 0; t < SCREEN_GONE_END_MS - 1000; t += 1000) {
      phone.input(pack(fakeFrame(), t + 1, t));
      g.advance(1000);
    }
    expect(g.ended).toBeFalsy();
    g.advance(2000);
    expect(g.ended).toBeTruthy();
  });

  it('keeps going when the screen comes back in time', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    screen.leave();
    g.advance(SCREEN_GONE_END_MS / 2);
    g.join(ANN, { device: 'screen' });
    g.advance(SCREEN_GONE_END_MS);
    phone.event({ ping: 1 });
    expect(g.ended).toBeFalsy();
  });

  it('forgets the phone when its seat goes', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    phone.leave();
    g.advance(50);
    expect(screen.state!.ph).toBe('none');
    expect(screen.state!.f).toBeUndefined();
  });
});

describe('frames', () => {
  it('puts the newest valid frame in the screen’s snapshot, with when it arrived', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    g.advance(100);
    phone.input(pack(fakeFrame(), 1, 50));
    phone.input(pack(fakeFrame('armsUp'), 2, 80));
    g.advance(20);
    expect(screen.state!.f).toMatchObject({ s: 2, tc: 80, p: 1 });
    expect(screen.state!.f!.at).toBeGreaterThanOrEqual(100);
    // An older one arriving late doesn't replace it.
    phone.input(pack(fakeFrame(), 1, 50));
    g.advance(20);
    expect(screen.state!.f!.s).toBe(2);
  });

  it('drops malformed input and input from the screen seat', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    const good = pack(fakeFrame(), 1, 10);
    const bad: unknown[] = [
      null,
      'x',
      { ...good, j: good.j.slice(1) },
      { ...good, j: good.j.map((v, i) => (i === 0 ? 1000 : v)) },
      { ...good, j: good.j.map((v, i) => (i === 0 ? -1 : v)) }, // half absent
      { ...good, o: [1, 2, 3] },
      { ...good, o: new Array(130).fill(5) }, // 65 points
      { ...good, tc: Infinity },
      { ...good, extra: 1 },
      { ...good, s: -1 },
    ];
    for (const b of bad) phone.input(b);
    screen.input(good);
    g.advance(50);
    expect(screen.state!.f).toBeUndefined();
    phone.input(good);
    g.advance(20);
    expect(screen.state!.f?.s).toBe(1);
  });

  it('shows no frame unless the phone is live', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    phone.input(pack(fakeFrame(), 1, 10));
    g.advance(20);
    expect(screen.state!.f).toBeDefined();
    phone.event({ status: 'stopped' });
    g.advance(20);
    expect(screen.state!.ph).toBe('stopped');
    expect(screen.state!.f).toBeUndefined();
  });

  it('keeps every screen snapshot under 1 KB, even with all joints and 64 outline points', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    const worst = { s: 123_456_789, tc: 12_345_678.9, p: 9, j: BODY_JOINTS.flatMap(() => [999, 999]), o: new Array(128).fill(999) };
    phone.input(worst);
    g.advance(20);
    expect(screen.state!.f?.o?.length).toBe(128);
    expect(JSON.stringify(screen.state).length).toBeLessThan(1024);
    expect(JSON.stringify(worst).length).toBeLessThan(4096);
    expect(JSON.stringify(phone.state).length).toBeLessThan(100);
  });
});

describe('phone status', () => {
  it('reports each status the phone sends, with the message for failures', () => {
    const { g, screen, phone } = setup();
    for (const st of ['unsupported', 'old', 'denied', 'forbidden', 'stopped', 'paused', 'live'] as const) {
      phone.event({ status: st });
      g.advance(20);
      expect(screen.state!.ph).toBe(st);
    }
    phone.event({ status: 'failed', message: 'The camera is in use' });
    g.advance(20);
    expect(screen.state).toMatchObject({ ph: 'failed', msg: 'The camera is in use' });
  });

  it('ignores statuses a phone may not claim', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    phone.event({ status: 'none' });
    phone.event({ status: 'away' });
    phone.event({ status: 'hacked' });
    g.advance(20);
    expect(screen.state!.ph).toBe('live');
  });

  it('is away after silence, and back when the phone speaks', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    g.advance(AWAY_MS + 100);
    expect(screen.state!.ph).toBe('away');
    phone.event({ ping: 1 });
    g.advance(20);
    expect(screen.state!.ph).toBe('live');
  });
});

describe('settings, stats and the clock', () => {
  it('relays the screen’s settings and restarts to the phone', () => {
    const { g, screen, phone } = setup();
    screen.event({ opts: { mode: 'full', preview: 'full' } });
    screen.event({ opts: { mode: 'sideways' } });
    screen.event({ restart: true });
    g.advance(20);
    expect(phone.state).toMatchObject({ opts: { mode: 'full', outline: true, preview: 'full' }, run: 1 });
    // The phone can't change them.
    phone.event({ opts: { outline: false } });
    phone.event({ restart: true });
    g.advance(20);
    expect(phone.state).toMatchObject({ opts: { outline: true }, run: 1 });
  });

  it('relays the phone’s stats to the screen only', () => {
    const { g, screen, phone } = setup();
    phone.event({ stats: stats({ thermal: 'fair', level: 1 }) });
    phone.event({ stats: { nope: true } });
    phone.event({ stats: { ...stats(), latency: undefined } }); // the screen reads every field
    phone.event({ stats: { ...stats(), thermal: 'molten' } });
    g.advance(20);
    const got = events(screen).filter((e) => 'stats' in e);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ stats: { thermal: 'fair', level: 1 } });
    expect(events(phone).some((e) => 'stats' in e)).toBe(false);
  });

  it('answers pings with the server’s clock', () => {
    const { g, screen } = setup();
    g.advance(1000);
    screen.event({ ping: 42.5 });
    const pong = events(screen).find((e) => 'pong' in e) as { pong: { c: number; s: number } };
    expect(pong.pong.c).toBe(42.5);
    expect(pong.pong.s).toBeGreaterThanOrEqual(1000);
  });

  it('records the desktop’s last summary as the room’s results, without coordinates', () => {
    const { g, screen } = setup();
    const summary: RunSummary = {
      seconds: 120,
      mode: 'upper',
      frames: 3500,
      latency: { p50: 120, p95: 160, max: 210, bound: 18 },
      rate: { desktop: 29, page: 30 },
      thermal: [[0, 'nominal']],
      levels: [[0, 0]],
    };
    screen.event({ summary: { ...summary, frames: 'many' } });
    screen.event({ summary });
    g.advance(20);
    g.host.end('finished');
    const results = g.ended?.results as Results;
    expect(results).toMatchObject({ v: 1, ...summary });
    expect(JSON.stringify(results)).not.toMatch(/"j"|"o"|joints|outline/);
  });
});
