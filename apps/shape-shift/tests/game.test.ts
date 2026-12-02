import { describe, expect, it, vi } from 'vitest';
import { playGame, type TestPlayer } from '@stacks/testing';
import { BODY_JOINTS, type BodyFrame, type BodyMode } from '@stacks/native';
import { pack, SCREEN_GONE_END_MS } from '@stacks/body-room';
import game, { maxScore } from '../game/server';
import { CAL_GIVE_UP_MS } from '../game/calibrate';
import { COUNTDOWN_MS, GAME_LENGTH, paceFor } from '../game/pacing';
import { asJoints, figure, POSES, T_POSE, targetsFor, type Points } from '../game/poses';
import { LOST_PAUSE_MS, QUIT_AWAY_MS, type GameResult, type PhoneSnapshot, type Results, type ScreenSnapshot, type ServerEvent, type Verdict } from '../game/protocol';
import { Autopilot, type Script } from '../web/src/autopilot';

const ANN = 'ann@test.dev';
const BOB = 'bob@test.dev';
const FRAME_MS = 33;
/** Capture to the room, as a phone would have it (the room scores by capture time). */
const LAG_MS = 90;

const frameOf = (p: Points): BodyFrame => ({ t: 0, ms: 0, size: { w: 720, h: 1280 }, people: Object.keys(p).length ? 1 : 0, joints: Object.keys(p).length ? asJoints(p) : {} });

function setup(mode: BodyMode = 'full', maxHours?: number) {
  const g = playGame(game, { maxPlayers: 3, ...(maxHours ? { maxHours } : {}) });
  const screen = g.join(ANN, { device: 'screen' }) as TestPlayer<ScreenSnapshot>;
  const phone = g.join(ANN, { device: 'phone' }) as TestPlayer<PhoneSnapshot>;
  let now = 0;
  let seq = 0;
  if (mode === 'upper') screen.event({ opts: { mode: 'upper' } });
  else screen.event({ opts: { mode: 'full' } });
  phone.event({ status: 'live' });
  /** Run for `ms`, the phone sending one frame per 33 ms from `pose(now)` (captured `lag` ms earlier). */
  const run = (ms: number, pose: (t: number) => Points | null, lag = LAG_MS) => {
    for (let k = 0; k < ms; k += FRAME_MS) {
      const p = pose(now);
      if (p) phone.input(pack(frameOf(p), seq++, now - lag));
      g.advance(FRAME_MS);
      now += FRAME_MS;
    }
  };
  const st = () => screen.state?.g.st;
  const T = () => figure(targetsFor(POSES[T_POSE]!, mode)!, mode);
  /** Play with an autopilot until `until` holds (or a limit). */
  const autoplay = (pilot: Autopilot, until: () => boolean, limit = 200_000) => {
    const start = now;
    while (!until() && now - start < limit) run(FRAME_MS, (t) => pilot.points(phone.state?.g ?? null, t));
  };
  return { g, screen, phone, run, st, T, autoplay, now: () => now };
}

const events = <E>(p: TestPlayer<unknown>, key: string) => (p.events as ServerEvent[]).filter((e) => key in e).map((e) => (e as Record<string, unknown>)[key] as E);

describe('a whole game', () => {
  it.each(['full', 'upper'] as const)('%s: T to calibrate and start, 12 silhouettes, all Perfect, results on both screens', (mode) => {
    const h = setup(mode);
    h.run(100, () => ({}));
    expect(h.st()).toBe('calib');
    h.autoplay(new Autopilot(mode), () => h.st() === 'over');
    const verdicts = events<Verdict>(h.screen, 'verdict');
    expect(verdicts.map((v) => v.grade)).toEqual(new Array(GAME_LENGTH).fill('perfect'));
    expect(events<Verdict>(h.phone, 'verdict')).toHaveLength(GAME_LENGTH);
    expect(verdicts.at(-1)!.total).toBe(maxScore());
    const over = events<GameResult>(h.screen, 'over')[0]!;
    expect(over).toMatchObject({ mode, score: maxScore(), max: maxScore(), perfect: 12, good: 0, miss: 0, pauses: 0, calibrations: 1, budget: 250, standard: false });
    expect(over.late.every((n) => n === 0)).toBe(true);
    expect(events<{ prop: unknown }>(h.screen, 'cal')).toHaveLength(1);
    expect(events(h.phone, 'cal')).toHaveLength(0); // the measurements go to the screen only
    expect(h.screen.state!.g).toMatchObject({ st: 'over', sc: maxScore() });
    expect(h.phone.state!.g).toMatchObject({ st: 'over', sc: maxScore() });
  });

  it('the demo’s script: a Good, a flaky wrist that still hits, a wrong pose, a pause and resume, a late one', () => {
    const h = setup('full');
    const script: Script = { 2: 'off', 3: 'wristDrop', 5: 'wrong', 6: 'away', 9: 'late' };
    h.autoplay(new Autopilot('full', script), () => h.st() === 'over');
    const grades = events<Verdict>(h.screen, 'verdict').map((v) => v.grade);
    const dbg = (events<Verdict>(h.screen, 'verdict').map((v) => `${POSES[v.pose]!.id}:${v.grade}:${v.quality}:${v.worst}`).join(' | '));
    expect(grades).toHaveLength(12);
    expect(grades[2]).toBe('good');
    expect(grades[3]).not.toBe('miss');
    expect(grades[5], dbg).toBe('miss');
    expect(grades[6]).toBe('perfect'); // taken back by the pause, then hit
    expect(grades[9]).toBe('miss');
    const phases = events<{ st: string; pc?: string }>(h.screen, 'phase');
    expect(phases).toContainEqual({ st: 'paused', pc: 'lost' });
    expect(events<GameResult>(h.screen, 'over')[0]).toMatchObject({ pauses: 1, calibrations: 2, miss: 2 });
    // The miss shows its limbs (from its best frame in the window), not all of them hits.
    const wrong = events<Verdict>(h.screen, 'verdict')[5]!;
    expect(wrong.features).toHaveLength(10);
    expect(wrong.features!.every((f) => f === 'hit')).toBe(false);
  });

  it.each(['full', 'upper'] as const)('%s: the autopilot hits every shape whatever order they come in (20 orders)', (mode) => {
    for (let k = 0; k < 20; k++) {
      const spy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000 + k * 7919);
      const h = setup(mode);
      spy.mockRestore();
      h.autoplay(new Autopilot(mode), () => h.st() === 'over');
      expect(events<Verdict>(h.screen, 'verdict').map((v) => v.grade), `order ${k}`).toEqual(new Array(GAME_LENGTH).fill('perfect'));
    }
  });

    it('a T held on the results screen starts another game, after the results have shown', () => {
    const h = setup('upper');
    h.autoplay(new Autopilot('upper'), () => h.st() === 'over');
    h.run(1500, h.T);
    expect(h.st()).toBe('over');
    h.run(3000, h.T);
    expect(h.st()).toBe('count');
  });
});

/** Calibrate, count down and play until the first silhouette is visible. */
function playing(mode: BodyMode = 'full') {
  const h = setup(mode);
  h.run(1300, h.T);
  expect(h.st()).toBe('count');
  h.run(COUNTDOWN_MS + 100, h.T);
  expect(h.st()).toBe('play');
  return h;
}

describe('hands off: the T and pausing', () => {
  it('reads the T only when the game isn’t running', () => {
    const h = playing();
    h.run(3000, h.T);
    expect(h.st()).toBe('play');
    expect(events(h.screen, 'cal')).toHaveLength(1);
  });

  it('pauses after 1.5 s of lost tracking, not 1.4 s', () => {
    const h = playing();
    h.run(1400, () => ({}));
    expect(h.st()).toBe('play');
    h.run(200, h.T);
    expect(h.st()).toBe('play');
    h.run(LOST_PAUSE_MS + 100, () => ({}));
    expect(h.screen.state!.g).toMatchObject({ st: 'paused', pc: 'lost' });
  });

  it('a seated player who drops both hands pauses; one missing wrist doesn’t', () => {
    const h = playing('upper');
    const one = () => {
      const p = h.T();
      delete p.rightWrist;
      return p;
    };
    h.run(2000, one);
    expect(h.st()).toBe('play');
    const both = () => {
      const p = h.T();
      delete p.rightWrist;
      delete p.leftWrist;
      return p;
    };
    h.run(LOST_PAUSE_MS + 100, both);
    expect(h.st()).toBe('paused');
  });

  it('stops the clock while paused, takes the silhouette back, and resumes with a T', () => {
    const h = playing();
    h.run(2000, h.T); // the first silhouette (visible after 1 s) is on its way
    const before = h.screen.state!.g.sil![0]!;
    h.run(LOST_PAUSE_MS + 100, () => ({}));
    expect(h.st()).toBe('paused');
    const frozen = h.screen.state!.g.sil;
    h.run(2000, () => ({}));
    expect(h.screen.state!.g.sil).toEqual(frozen);
    h.run(1300, h.T);
    expect(h.st()).toBe('count');
    const back = h.screen.state!.g.sil![0]!;
    expect(back[0]).toBe(before[0]);
    expect(back[1]).toBe(back[2]); // it starts its approach again
    expect(events(h.screen, 'verdict')).toHaveLength(0);
  });

  it('quits after 60 s out of view while paused', () => {
    const h = playing();
    h.run(LOST_PAUSE_MS + 100, () => ({}));
    h.run(QUIT_AWAY_MS - LOST_PAUSE_MS - 1000, () => ({}));
    expect(h.st()).toBe('paused');
    h.run(1500, () => ({}));
    expect(h.st()).toBe('over');
    expect(events<GameResult>(h.screen, 'over')[0]).toMatchObject({ pauses: 1 });
  });

  it('pauses when the phone stops, and when the desktop goes; the room ends a minute after the desktop goes', () => {
    const h = playing();
    h.phone.event({ status: 'stopped' });
    h.run(100, h.T);
    expect(h.screen.state!.g).toMatchObject({ st: 'paused', pc: 'phone' });
    const k = playing();
    k.screen.leave();
    k.run(500, k.T);
    expect(k.phone.state!.g).toMatchObject({ st: 'paused', pc: 'screen' });
    k.run(SCREEN_GONE_END_MS + 1000, k.T);
    expect(k.g.ended).toBeTruthy();
    const results = k.g.ended!.results as Results;
    expect(results.games).toHaveLength(1);
    expect(JSON.stringify(results)).not.toMatch(/"j"|joints|prop|tilt|upperArm/);
  });
});

describe('from the review', () => {
  it('a T doesn’t resume while the desktop is gone, nor Resume while the phone is stopped', () => {
    const h = playing();
    h.screen.leave();
    h.run(500, h.T);
    expect(h.phone.state!.g).toMatchObject({ st: 'paused', pc: 'screen' });
    h.run(10_000, h.T);
    expect(h.phone.state!.g.st).toBe('paused');
    const k = playing();
    k.phone.event({ status: 'stopped' });
    k.run(100, () => null);
    k.screen.event({ game: 'resume' });
    k.run(500, () => null);
    expect(k.screen.state!.g).toMatchObject({ st: 'paused', pc: 'phone' });
    k.screen.event({ game: 'end' });
    k.run(100, () => null);
    expect(events<GameResult>(k.screen, 'over')[0]).toMatchObject({ pauses: 1, calibrations: 1 });
  });

  it('keeps a game in progress in the results when the room ends another way (here its time limit)', () => {
    const h = setup('full', 18 / 3600);
    h.autoplay(new Autopilot('full'), () => !!h.g.ended);
    const results = h.g.ended!.results as Results;
    expect(events(h.screen, 'over')).toHaveLength(0);
    expect(results.games).toHaveLength(1);
    expect(results!.games[0]).toMatchObject({ perfect: 2, score: 210 });
  });

  it('a phone that rejoins late in a pause isn’t ended by its old feed’s timer', () => {
    const h = playing();
    h.run(LOST_PAUSE_MS + 100, () => ({}));
    h.run(QUIT_AWAY_MS - 3000, () => null);
    h.phone.leave();
    const phone2 = h.g.join(ANN, { device: 'phone' }) as TestPlayer<PhoneSnapshot>;
    phone2.event({ status: 'starting' });
    h.run(2500, () => null);
    expect(h.st()).toBe('paused');
  });

  it('re-sending the same mode doesn’t restart calibration', () => {
    const h = setup('full');
    h.run(CAL_GIVE_UP_MS + 500, () => ({}));
    expect(h.screen.state!.g.cal?.fail).toBe(true);
    h.screen.event({ opts: { mode: 'full' } });
    h.run(100, () => ({}));
    expect(h.screen.state!.g.cal?.fail).toBe(true);
  });

  it('counts no calibration for a game on standard sizes', () => {
    const h = setup('full');
    h.run(100, () => ({}));
    expect(h.st()).toBe('calib');
    h.screen.event({ game: 'standard' });
    h.run(100, () => ({}));
    h.screen.event({ game: 'end' });
    h.run(100, () => ({}));
    expect(events<GameResult>(h.screen, 'over')[0]).toMatchObject({ calibrations: 0, standard: true });
  });
});

describe('the desktop’s controls', () => {
  it('pause, resume, end, new game', () => {
    const h = playing();
    h.screen.event({ game: 'pause' });
    h.run(100, h.T);
    expect(h.screen.state!.g).toMatchObject({ st: 'paused', pc: 'desk' });
    h.screen.event({ game: 'resume' });
    h.run(100, h.T);
    expect(h.st()).toBe('count');
    h.screen.event({ game: 'end' });
    h.run(100, h.T);
    expect(h.st()).toBe('over');
    h.screen.event({ game: 'new' });
    h.run(100, h.T);
    expect(h.st()).toBe('count'); // calibrated already
  });

  it('recalibrate pauses a game (the T resumes it), or asks for a T between games', () => {
    const h = playing();
    h.screen.event({ game: 'recalibrate' });
    h.run(100, () => ({}));
    expect(h.st()).toBe('paused');
    h.screen.event({ game: 'end' });
    h.screen.event({ game: 'recalibrate' });
    h.run(100, () => ({}));
    expect(h.st()).toBe('calib');
  });

  it('the phone can’t use them, nor can anyone else', () => {
    const h = playing();
    h.phone.event({ game: 'end' });
    const bob = h.g.join(BOB, { device: 'screen' });
    bob.event({ game: 'end' });
    h.run(100, h.T);
    expect(h.st()).toBe('play');
    expect(bob.state).toEqual({ t: expect.any(Number), refused: true });
    expect(events(bob, 'verdict')).toHaveLength(0);
  });

  it('keeps the mode for the game in progress', () => {
    const h = playing('full');
    h.screen.event({ opts: { mode: 'upper', outline: false } });
    h.run(100, h.T);
    expect(h.screen.state!.opts).toMatchObject({ mode: 'full', outline: false });
  });

  it('a budget applies from the next game, with its floors', () => {
    const h = setup('full');
    h.screen.event({ budget: 600 });
    h.screen.event({ budget: 601 });
    h.run(1300, h.T);
    h.run(COUNTDOWN_MS + 100, h.T);
    expect(h.screen.state!.g.b).toBe(600);
    h.run(3000, h.T);
    expect(h.screen.state!.g.sil![0]![2]).toBe(paceFor(0, 600).visible);
  });
});

describe('from the review of #193', () => {
  it('Resume while the player is still out of view doesn’t restart the countdown or count more pauses', () => {
    const h = playing();
    h.run(LOST_PAUSE_MS + 100, () => ({}));
    expect(h.screen.state!.g).toMatchObject({ st: 'paused', pc: 'lost' });
    for (let k = 0; k < 5; k++) {
      h.screen.event({ game: 'resume' });
      h.run(200, () => ({}));
      expect(h.st()).toBe('paused');
    }
    h.screen.event({ game: 'end' });
    h.run(100, () => ({}));
    expect(events<GameResult>(h.screen, 'over')[0]).toMatchObject({ pauses: 1 });
  });

  it('Recalibrate while paused waits for a T: the desktop’s Resume can’t skip it', () => {
    const h = playing();
    h.screen.event({ game: 'pause' });
    h.run(100, h.T);
    expect(h.st()).toBe('paused');
    h.screen.event({ game: 'recalibrate' });
    h.run(100, () => null);
    expect(h.screen.state!.g.rc).toBe(true);
    h.screen.event({ game: 'resume' });
    h.run(100, () => null);
    expect(h.st()).toBe('paused');
    h.run(1300, h.T);
    expect(h.st()).toBe('count');
    expect(h.screen.state!.g.rc).toBeUndefined();
    h.screen.event({ game: 'end' });
    h.run(100, () => null);
    expect(events<GameResult>(h.screen, 'over')[0]).toMatchObject({ calibrations: 2 });
  });

  it('Recalibrate mid-game pauses and needs a T too', () => {
    const h = playing();
    h.screen.event({ game: 'recalibrate' });
    h.run(100, h.T);
    expect(h.screen.state!.g).toMatchObject({ st: 'paused', rc: true });
    h.screen.event({ game: 'resume' });
    h.run(100, () => null);
    expect(h.st()).toBe('paused');
  });

  it('a desktop that rejoins gets the calibration again, marked as not new', () => {
    const h = playing();
    h.screen.leave();
    h.run(500, h.T);
    const screen2 = h.g.join(ANN, { device: 'screen' }) as TestPlayer<ScreenSnapshot>;
    h.run(100, h.T);
    const cal = events<{ prop: unknown; again?: true }>(screen2, 'cal');
    expect(cal).toHaveLength(1);
    expect(cal[0]).toMatchObject({ again: true });
    expect(cal[0]!.prop).toEqual(events<{ prop: unknown }>(h.screen, 'cal')[0]!.prop);
  });

  it('a game on standard sizes resumed with a T is no longer marked standard', () => {
    const h = setup('full');
    h.run(100, () => ({}));
    h.screen.event({ game: 'standard' });
    h.run(100, () => ({}));
    h.screen.event({ game: 'pause' });
    h.run(100, () => ({}));
    h.run(1300, h.T);
    expect(h.st()).toBe('count');
    expect(h.screen.state!.g.std).toBeUndefined();
    h.screen.event({ game: 'end' });
    h.run(100, () => ({}));
    expect(events<GameResult>(h.screen, 'over')[0]).toMatchObject({ standard: false, calibrations: 1 });
  });

  it('marks a give-up explicitly, and a new game’s countdown as fresh (a resume’s isn’t)', () => {
    const h = setup('full');
    h.run(CAL_GIVE_UP_MS + 500, () => ({}));
    expect(events<{ fail?: true }>(h.screen, 'phase').filter((p) => p.fail)).toHaveLength(1);
    h.run(1300, h.T);
    expect(events(h.screen, 'phase')).toContainEqual({ st: 'count', fresh: true });
    h.screen.event({ game: 'pause' });
    h.run(100, () => ({}));
    h.run(1300, h.T);
    const counts = events<{ st: string; fresh?: true }>(h.screen, 'phase').filter((p) => p.st === 'count');
    expect(counts).toEqual([{ st: 'count', fresh: true }, { st: 'count' }]);
  });
});

describe('calibration that doesn’t work', () => {
  it('names the check, gives up after 60 s, and plays with standard sizes', () => {
    const h = setup('full');
    const noFeet = () => {
      const p = h.T();
      delete p.leftAnkle;
      delete p.rightAnkle;
      return p;
    };
    h.run(1000, noFeet);
    expect(h.screen.state!.g.cal).toMatchObject({ p: 0, why: 'feet' });
    h.run(CAL_GIVE_UP_MS, noFeet);
    expect(h.screen.state!.g.cal).toMatchObject({ fail: true, why: 'feet' });
    expect(events<{ why?: string }>(h.screen, 'phase')).toContainEqual({ st: 'calib', fail: true, why: 'feet' });
    h.screen.event({ game: 'standard' });
    h.run(100, noFeet);
    expect(h.screen.state!.g).toMatchObject({ st: 'count', std: true });
  });
});

describe('scoring in the room', () => {
  it('counts a frame captured inside a window that arrives after the verdict as late', () => {
    const h = playing();
    h.autoplay(new Autopilot('full'), () => events(h.screen, 'verdict').length >= 1);
    expect(events<Verdict>(h.screen, 'verdict')[0]!.grade).toBe('perfect');
    // Decided a budget after the arrival: a frame captured half a second ago was inside the window.
    h.phone.input(pack(frameOf(h.T()), 99_999, h.now() - 500));
    h.screen.event({ game: 'end' });
    h.run(100, h.T);
    expect(events<GameResult>(h.screen, 'over')[0]!.late[0]).toBe(1);
  });

  it('a slow path inside the budget still hits', () => {
    const h = setup('full');
    const pilot = new Autopilot('full');
    const start = h.now();
    while (events(h.screen, 'verdict').length < 2 && h.now() - start < 60_000) h.run(FRAME_MS, (t) => pilot.points(h.phone.state?.g ?? null, t), 200);
    expect(events<Verdict>(h.screen, 'verdict').map((v) => v.grade)).toEqual(['perfect', 'perfect']);
  });
});

describe('sizes', () => {
  it('keeps the largest screen snapshot under 1 KB', () => {
    const h = playing('full');
    h.run(2500, h.T);
    const worst = { s: 123_456_789, tc: 12_345_678.9, p: 9, j: BODY_JOINTS.flatMap(() => [999, 999]), o: new Array(128).fill(999) };
    h.phone.input(worst);
    h.g.advance(20);
    expect(h.screen.state!.g.sil?.length).toBeGreaterThan(0);
    expect(h.screen.state!.f?.o?.length).toBe(128);
    expect(JSON.stringify(h.screen.state).length).toBeLessThan(1024);
    expect(JSON.stringify(h.phone.state).length).toBeLessThan(150);
  });
});
