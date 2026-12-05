import { describe, expect, it } from 'vitest';
import { playGame, type TestPlayer } from '@stacks/testing';
import { BODY_JOINTS, type BodyFrame } from '@stacks/native';
import { OUTLINE_POINTS, pack, SCREEN_GONE_END_MS, type RunSummary } from '@stacks/body-room';
import game from '../game/server';
import { validResults, type ConductResults, type PhoneSnapshot, type Results, type ScreenSnapshot, type ServerEvent } from '../game/protocol';
import { frameOf } from './helpers';

const ANN = 'ann@test.dev';
const BOB = 'bob@test.dev';

function setup() {
  const g = playGame(game, { maxPlayers: 3 });
  const screen = g.join(ANN, { device: 'screen' }) as TestPlayer<ScreenSnapshot>;
  const phone = g.join(ANN, { device: 'phone' }) as TestPlayer<PhoneSnapshot>;
  return { g, screen, phone };
}

const telemetry: RunSummary = { seconds: 60, mode: 'full', frames: 1700, latency: { p50: 110, p95: 150, max: 220, bound: 12 }, rate: { desktop: 29, page: 30 }, thermal: [[0, 'nominal']], levels: [[0, 0]] };
const RESULTS: ConductResults = {
  sessions: [{ mode: 'full', seconds: 180, pieces: 2, sections: 6, gestures: { begin: 2, sweep: 5, crescendo: 3, sustain: 1, rest: 1, next: 1 }, pauses: 1 }],
  sound: { p50: 120, p95: 170, max: 240, base: 0.01, output: null },
  particles: { min: 750, max: 1500 },
  telemetry,
};

describe('the room relays', () => {
  it('passes the newest frame to the screen; the phone gets the settings and the music’s state', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    phone.input(pack(frameOf({ leftShoulder: [0.6, 0.25], rightShoulder: [0.4, 0.25] }), 1, 100));
    g.advance(50);
    expect(screen.state!.f).toMatchObject({ s: 1, tc: 100 });
    expect(phone.state!.g).toEqual({ st: 'ready', piece: 0, sec: 0 });
    screen.event({ conduct: { st: 'playing', piece: 2, sec: 3 } });
    g.advance(20);
    expect(phone.state!.g).toEqual({ st: 'playing', piece: 2, sec: 3 });
    expect('g' in screen.state!).toBe(false);
  });

  it('ignores a bad state, and the phone’s own attempts', () => {
    const { g, screen, phone } = setup();
    for (const bad of [{ st: 'loud', piece: 0, sec: 0 }, { st: 'rest', piece: 3, sec: 0 }, { st: 'rest', piece: 0, sec: 4 }, { st: 'rest', piece: 0.5, sec: 0 }, null]) screen.event({ conduct: bad });
    phone.event({ conduct: { st: 'paused', piece: 1, sec: 1 } });
    g.advance(20);
    expect(phone.state!.g).toEqual({ st: 'ready', piece: 0, sec: 0 });
  });

  it('refuses someone else’s seat', () => {
    const { g } = setup();
    const bob = g.join(BOB, { device: 'screen' }) as TestPlayer<unknown>;
    bob.event({ conduct: { st: 'paused', piece: 1, sec: 1 } });
    g.advance(20);
    expect(bob.events as ServerEvent[]).toContainEqual({ notYours: true });
    expect(bob.state).toEqual({ t: expect.any(Number), refused: true });
  });

  it('the largest screen snapshot stays under 1 KB', () => {
    const { g, screen, phone } = setup();
    const full: BodyFrame = {
      t: 0,
      ms: 0,
      size: { w: 720, h: 1280 },
      people: 3,
      joints: Object.fromEntries(BODY_JOINTS.map((j) => [j, { x: 0.123, y: 0.987, c: 1 }])),
      outline: Array.from({ length: OUTLINE_POINTS }, (_, i) => [0.1 + i / 100, 0.9 - i / 100] as [number, number]),
    };
    phone.event({ status: 'failed', message: 'x'.repeat(120) });
    phone.input(pack(full, 123456, 1234567.8));
    g.advance(50);
    expect(JSON.stringify(screen.state).length).toBeLessThan(1024);
    expect(JSON.stringify(phone.state).length).toBeLessThan(200);
  });

  it('ends itself a minute after the screen goes', () => {
    const { g, screen, phone } = setup();
    phone.event({ status: 'live' });
    screen.leave();
    g.advance(SCREEN_GONE_END_MS - 1000);
    expect(g.ended).toBeFalsy();
    g.advance(2000);
    expect(g.ended).toBeTruthy();
  });
});

describe('results', () => {
  it('keeps the desktop’s last good results: numbers only, no joints', () => {
    const { g, screen } = setup();
    screen.event({ results: { ...RESULTS, sound: { ...RESULTS.sound, p50: 'fast' } } });
    screen.event({ results: RESULTS });
    screen.event({ results: { ...RESULTS, sessions: [{ ...RESULTS.sessions[0]!, gestures: { begin: 1 } }] } });
    g.advance(20);
    g.host.end('finished');
    const r = g.ended?.results as Results;
    expect(r).toMatchObject({ v: 1, ...RESULTS });
    expect(JSON.stringify(r)).not.toMatch(/"j"|"o"|joints|outline|"x"|"h"/);
  });

  it('End: the last results and the ending in one message', () => {
    const { g, screen } = setup();
    screen.event({ results: { ...RESULTS, particles: { min: 1, max: 1 } } });
    screen.event({ results: RESULTS, end: true });
    g.advance(20);
    expect(g.ended?.results).toMatchObject({ v: 1, ...RESULTS });
  });

  it('checks every field, and drops anything extra', () => {
    expect(validResults({ ...RESULTS, extra: 1, sessions: [{ ...RESULTS.sessions[0]!, wrist: [1, 2] }] })).toEqual(RESULTS);
    expect(validResults({ ...RESULTS, telemetry: null })).toMatchObject({ telemetry: null });
    expect(validResults({ ...RESULTS, telemetry: { frames: 1 } })).toBeNull();
    expect(validResults({ ...RESULTS, sessions: Array.from({ length: 51 }, () => RESULTS.sessions[0]) })).toBeNull();
    expect(validResults({ ...RESULTS, sessions: [{ ...RESULTS.sessions[0]!, mode: 'lying' }] })).toBeNull();
    expect(validResults({ ...RESULTS, particles: { min: 'few', max: 1 } })).toBeNull();
  });
});
