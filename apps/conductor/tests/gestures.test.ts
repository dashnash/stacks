import { describe, expect, it } from 'vitest';
import { BEGIN_MS, Conductor, END_AWAY_MS, NEXT_MS, PAUSE_MS, REST_MS, STILL_MS, type ConductEvent } from '../game/gestures';
import type { Signals } from '../game/signals';
import { sig } from './helpers';

const UP = { h: 1.2 };
const DOWN = { h: -1.6 };

/** Feed the same signals every 33 ms from `from` to `to` (ms), with ticks; returns the events. */
function hold(c: Conductor, s: Signals | ((t: number) => Signals), from: number, to: number): ConductEvent[] {
  const out: ConductEvent[] = [];
  for (let t = from; t <= to; t += 33) out.push(...c.frame(typeof s === 'function' ? s(t) : s, t), ...c.tick(t));
  return out;
}
const gestures = (es: ConductEvent[]) => es.flatMap((e) => (e.kind === 'gesture' ? [e.g] : []));

function playing() {
  const c = new Conductor();
  hold(c, sig(UP, UP), 0, BEGIN_MS + 50);
  hold(c, sig({ h: 0 }, { h: 0, v: 1 }), 1100, 1300);
  expect(c.st).toBe('playing');
  return c;
}

describe('begin, rest and the next piece', () => {
  it('begins after both hands are up for 1 s, not before', () => {
    const c = new Conductor();
    expect(gestures(hold(c, sig(UP, UP), 0, 950))).toEqual([]);
    expect(c.st).toBe('ready');
    const es = hold(c, sig(UP, UP), 990, 1050);
    expect(gestures(es)).toEqual(['begin']);
    expect(c.st).toBe('playing');
  });

  it('one hand up doesn’t begin; letting go restarts the hold', () => {
    const c = new Conductor();
    hold(c, sig(UP, { h: 0 }), 0, 1500);
    expect(c.st).toBe('ready');
    hold(c, sig(UP, UP), 1500, 2200);
    hold(c, sig({ h: 0 }, { h: 0 }), 2233, 2300);
    hold(c, sig(UP, UP), 2333, 3000);
    expect(c.st).toBe('ready');
    hold(c, sig(UP, UP), 3033, 3400);
    expect(c.st).toBe('playing');
  });

  it('rests after both arms are down for 1 s (standing), or both wrists gone with the shoulders seen (seated)', () => {
    let c = playing();
    hold(c, sig(DOWN, DOWN), 2000, 2000 + REST_MS - 50);
    expect(c.st).toBe('playing');
    hold(c, sig(DOWN, DOWN), 2000 + REST_MS - 17, 2000 + REST_MS + 50);
    expect(c.st).toBe('rest');

    c = playing();
    hold(c, sig({ present: false, missingMs: 500 }, { present: false, missingMs: 500 }), 2000, 3100);
    expect(c.st).toBe('rest');
    expect(c.lostFor(3100)).toBeNull();
  });

  it('the right hand alone up for 1.5 s, in rest, plays the next piece (from its first section)', () => {
    const c = playing();
    hold(c, sig(DOWN, DOWN), 2000, 3100);
    c.command('section', 3100);
    expect(c.sec).toBe(1);
    hold(c, sig(DOWN, UP), 3200, 3200 + NEXT_MS - 50);
    expect(c.piece).toBe(0);
    const es = hold(c, sig(DOWN, UP), 3200 + NEXT_MS - 17, 3200 + NEXT_MS + 50);
    expect(gestures(es)).toEqual(['next']);
    expect([c.piece, c.sec, c.st]).toEqual([1, 0, 'rest']);
  });

  it('keeping the right hand up moves on one piece only; down and up again moves on another', () => {
    const c = playing();
    hold(c, sig(DOWN, DOWN), 2000, 3100);
    expect(gestures(hold(c, sig(DOWN, UP), 3200, 3200 + 3 * NEXT_MS + 100))).toEqual(['next']);
    expect(c.piece).toBe(1);
    hold(c, sig(DOWN, DOWN), 8000, 8200);
    expect(gestures(hold(c, sig(DOWN, UP), 8300, 8300 + NEXT_MS + 50))).toEqual(['next']);
    expect(c.piece).toBe(2);
  });

  it('the right hand up while playing is just music, not the next piece', () => {
    const c = playing();
    hold(c, sig({ h: -1 }, UP), 2000, 5000);
    expect([c.piece, c.st]).toEqual([0, 'playing']);
  });
});

describe('while playing', () => {
  it('both hands up again is a crescendo (each time they go up)', () => {
    const c = playing();
    expect(c.crescendo).toBe(false);
    expect(gestures(hold(c, sig(UP, UP), 2000, 2100))).toEqual(['crescendo']);
    expect(c.crescendo).toBe(true);
    hold(c, sig({ h: 0, v: 1 }, { h: 0, v: 1 }), 2133, 2200);
    expect(c.crescendo).toBe(false);
    expect(gestures(hold(c, sig(UP, UP), 2233, 2300))).toEqual(['crescendo']);
  });

  /** A hand going sideways by `dx` body units over `ms`, at a steady speed. */
  const sweepOf = (dx: number, ms: number, dh = 0) => (t: number) => {
    const u = Math.max(0, Math.min(1, (t - 2000) / ms));
    return sig({ h: 0 }, { x: -1 + dx * u, h: 0.2 + dh * u, v: u > 0 && u < 1 ? (Math.hypot(dx, dh) / ms) * 1000 : 0 });
  };

  it('a sweep of 2 u in under 500 ms moves to the next section; one taking 600 ms doesn’t', () => {
    let c = playing();
    let es = hold(c, sweepOf(2.4, 300), 1967, 2400);
    expect(gestures(es)).toEqual(['sweep']);
    expect(c.sec).toBe(1);

    c = playing();
    es = hold(c, sweepOf(2.4, 700), 1967, 2800);
    expect(gestures(es)).toEqual([]);
  });

  it('a vertical sweep isn’t one, and another sweep within 2 s is ignored', () => {
    let c = playing();
    expect(gestures(hold(c, sweepOf(2.1, 300, 1.4), 1967, 2400))).toEqual([]);

    c = playing();
    hold(c, sweepOf(2.4, 300), 1967, 2400);
    hold(c, (t) => sweepOf(-2.4, 300)(t - 600), 2433, 3000);
    expect(c.sec).toBe(1);
    hold(c, (t) => sweepOf(2.4, 300)(t - 2500), 4400, 5000);
    expect(c.sec).toBe(2);
  });

  it('holding still for 1.2 s sustains; moving again releases', () => {
    const c = playing();
    hold(c, sig({ h: 0.3, v: 0.05 }, { h: 0.3, v: 0.05 }), 2000, 2000 + STILL_MS - 50);
    expect(c.sustain).toBe(false);
    const es = hold(c, sig({ h: 0.3, v: 0.05 }, { h: 0.3, v: 0.05 }), 2000 + STILL_MS - 17, 2000 + STILL_MS + 50);
    expect(gestures(es)).toEqual(['sustain']);
    expect(c.sustain).toBe(true);
    hold(c, sig({ h: 0.3, v: 0.2 }, { h: 0.3, v: 0.05 }), 3300, 3400);
    expect(c.sustain).toBe(true); // under the release speed
    hold(c, sig({ h: 0.3, v: 1 }, { h: 0.3, v: 0.05 }), 3433, 3500);
    expect(c.sustain).toBe(false);
  });

  it('holding still with both hands up is the crescendo, not a sustain', () => {
    const c = playing();
    hold(c, sig(UP, UP), 2000, 5000);
    expect([c.crescendo, c.sustain]).toEqual([true, false]);
  });
});

describe('lost tracking: a gentle pause, never an error', () => {
  it('pauses after 3 s out of view, not at 2.9 s; back in view is rest, with a welcome', () => {
    const c = playing();
    const away = sig({}, {}, { seen: false, people: 0 });
    hold(c, away, 2000, 2000 + PAUSE_MS - 100);
    expect(c.st).toBe('playing');
    expect(c.lostFor(2000 + PAUSE_MS - 100)).toBeGreaterThan(2800);
    const es = hold(c, away, 2000 + PAUSE_MS - 67, 2000 + PAUSE_MS + 50);
    expect(es.find((e) => e.kind === 'state')).toMatchObject({ to: 'paused', cause: 'lost' });
    hold(c, sig({ h: 0 }, { h: 0 }), 6000, 6100);
    expect([c.st, c.welcome]).toEqual(['rest', true]);
    hold(c, sig(UP, UP), 6133, 7200);
    expect([c.st, c.welcome]).toEqual(['playing', false]);
  });

  it('no frames at all (the phone stopped) pauses the same way, by the clock', () => {
    const c = playing();
    for (let t = 1400; t < 1300 + 500 + PAUSE_MS - 100; t += 100) c.tick(t);
    expect(c.st).toBe('playing');
    c.tick(1300 + 500 + PAUSE_MS + 100);
    expect(c.st).toBe('paused');
  });

  it('paused for 60 s ends the session: back to ready', () => {
    const c = playing();
    c.phoneGone(2000);
    c.tick(2000 + PAUSE_MS);
    expect(c.st).toBe('paused');
    c.tick(2000 + PAUSE_MS + END_AWAY_MS - 1);
    expect(c.st).toBe('paused');
    const es = c.tick(2000 + PAUSE_MS + END_AWAY_MS);
    expect(es).toEqual([expect.objectContaining({ kind: 'state', to: 'ready', cause: 'away' })]);
  });

  it('out of view before a begin stays ready (nothing to pause)', () => {
    const c = new Conductor();
    c.tick(0, false);
    c.tick(PAUSE_MS + 10);
    expect(c.st).toBe('ready');
  });
});

describe('the desktop’s controls', () => {
  it('begin, rest, next section, next piece and end', () => {
    const c = new Conductor();
    expect(c.command('begin', 0)).toEqual([expect.objectContaining({ kind: 'state', to: 'playing', cause: 'desk' })]);
    c.command('section', 10);
    c.command('section', 20);
    expect(c.sec).toBe(2);
    c.command('rest', 30);
    expect(c.st).toBe('rest');
    c.command('next', 40);
    expect([c.piece, c.sec, c.st]).toEqual([1, 0, 'rest']);
    c.command('next', 50);
    c.command('next', 60);
    expect(c.piece).toBe(0);
    c.command('end', 70);
    expect(c.st).toBe('ready');
    expect(c.conduct).toEqual({ st: 'ready', piece: 0, sec: 0 });
  });
});
