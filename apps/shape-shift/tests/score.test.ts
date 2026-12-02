import { describe, expect, it } from 'vitest';
import { isTracked, type BodyFrame } from '@stacks/native';
import { angleError, direction, features, level, MODE_FEATURES, SCORING_JOINTS, wrap } from '../game/angles';
import { checkT, TCalibrator, CAL_HOLD_MS } from '../game/calibrate';
import { GAME_LENGTH, paceFor, sequence, LEVELS, DEFAULT_BUDGET_MS, decideAfter } from '../game/pacing';
import { ANCHOR, asJoints, figure, modePoses, POSES, poseIndex, STANDARD, targetsFor, type Targets } from '../game/poses';
import { bestHold, featureGrade, featureScore, GAP_MS, gradeOf, HOLD_MS, limbGrades, MATCH, pointsFor, scoreFrame, type Sample } from '../game/score';

const sample = (t: number, score: number, errors: Sample['errors'] = []): Sample => ({ t, score, match: score >= MATCH, errors });
import { maxScore } from '../game/server';

const frameOf = (pts: ReturnType<typeof figure>, people = 1): Pick<BodyFrame, 'joints' | 'people'> => ({ joints: asJoints(pts), people });
const pose = (id: string) => POSES[poseIndex(id)]!;
const T = (mode: 'full' | 'upper') => targetsFor(pose('t'), mode)!;

/** Rotate every point about the picture's centre by `deg` (in pixels), as a tilted phone would. */
function tilted(pts: ReturnType<typeof figure>, deg: number) {
  const r = (deg * Math.PI) / 180;
  const out: typeof pts = {};
  for (const [k, [x, y]] of Object.entries(pts)) {
    const px = (x - 0.5) * 720;
    const py = (y - 0.5) * 1280;
    out[k as keyof typeof pts] = [(px * Math.cos(r) - py * Math.sin(r)) / 720 + 0.5, (px * Math.sin(r) + py * Math.cos(r)) / 1280 + 0.5];
  }
  return out;
}

describe('angles', () => {
  it('0 is down, +90 the player’s left (the unmirrored picture’s right), 180 up', () => {
    const o = { x: 0.5, y: 0.5 };
    expect(direction(o, { x: 0.5, y: 0.6 })).toBeCloseTo(0, 6);
    expect(direction(o, { x: 0.6, y: 0.5 })).toBeCloseTo(90, 6);
    expect(direction(o, { x: 0.4, y: 0.5 })).toBeCloseTo(-90, 6);
    expect(Math.abs(direction(o, { x: 0.5, y: 0.4 }))).toBeCloseTo(180, 6);
    // Pixels, not fractions: 0.1 across is 72 px, 0.1 down is 128 px.
    expect(direction(o, { x: 0.6, y: 0.6 })).toBeCloseTo((Math.atan2(72, 128) * 180) / Math.PI, 6);
  });

  it('the shoulder line is positive when the left shoulder is lower', () => {
    expect(level({ x: 0.4, y: 0.3 }, { x: 0.6, y: 0.3 })).toBeCloseTo(0, 6);
    expect(level({ x: 0.4, y: 0.3 }, { x: 0.6, y: 0.32 })).toBeGreaterThan(0);
  });

  it('wraps past ±180', () => {
    expect(wrap(190)).toBe(-170);
    expect(wrap(-180)).toBe(180);
    expect(angleError(175, -175)).toBeCloseTo(10, 9);
  });

  it('a figure built from targets measures back to them, in each mode', () => {
    for (const mode of ['full', 'upper'] as const)
      for (const i of modePoses(mode)) {
        const t = targetsFor(POSES[i]!, mode)!;
        const a = features(asJoint(figure(t, mode)));
        for (const [f, v] of Object.entries(t)) expect(angleError(a[f as keyof typeof a]!, v), `${POSES[i]!.id} ${mode} ${f}`).toBeLessThan(1e-6);
      }
  });

  it('the left arm is the player’s left: a figure’s left wrist is on the picture’s right in a T', () => {
    const p = figure(T('full'), 'full');
    expect(p.leftWrist![0]).toBeGreaterThan(p.rightWrist![0]);
  });

  it('upper body has no waist or legs; absent joints give null features', () => {
    const a = features(asJoint(figure(T('upper'), 'upper')));
    expect(a.torso).toBeNull();
    expect(a.lThigh).toBeNull();
    expect(MODE_FEATURES.upper).not.toContain('torso');
  });

  it('takes the phone’s tilt off every angle', () => {
    const straight = figure(targetsFor(pose('goalpost'), 'full')!, 'full');
    const leaning = tilted(straight, 8);
    const tilt = level(asJoint(leaning).joints.rightShoulder!, asJoint(leaning).joints.leftShoulder!);
    expect(tilt).toBeCloseTo(8, 6);
    const fixed = features(asJoint(leaning), tilt);
    const want = features(asJoint(straight));
    for (const f of MODE_FEATURES.full) expect(angleError(fixed[f]!, want[f]!)).toBeLessThan(1e-6);
  });
});

function asJoint(pts: ReturnType<typeof figure>) {
  return { joints: asJoints(pts) as BodyFrame['joints'] };
}

describe('one frame against a pose', () => {
  it('scores 1 within 20°, 0 at 40° or more, a straight line between', () => {
    expect(featureScore(0)).toBe(1);
    expect(featureScore(19.9)).toBe(1);
    expect(featureScore(20)).toBe(1);
    expect(featureScore(30)).toBeCloseTo(0.5, 9);
    expect(featureScore(39.9)).toBeCloseTo(0.005, 9);
    expect(featureScore(40)).toBe(0);
    expect(featureScore(40.1)).toBe(0);
    expect(featureScore(179)).toBe(0);
    expect([featureGrade(20), featureGrade(20.1), featureGrade(40), featureGrade(null)]).toEqual(['hit', 'close', 'off', 'absent']);
  });

  it('an absent joint scores 0 for every feature that uses it, and is reported absent', () => {
    const t = T('upper');
    const f = asJoint(figure(t, 'upper'));
    delete f.joints.leftElbow;
    const s = scoreFrame(features(f), t);
    expect(s.errors.filter(([, e]) => e === null).map(([n]) => n)).toEqual(['lUpper', 'lFore']);
    expect(s.score).toBeCloseTo(3 / 5, 9);
    expect(s.match).toBe(false);
  });

  it('needs every limb: a high mean with one limb off by 40° doesn’t match', () => {
    const t = T('full');
    const pts = figure({ ...t, lFore: 180 }, 'full'); // the left forearm up: 90° off, the other nine right
    const s = scoreFrame(features(asJoint(pts)), t);
    expect(s.score).toBeCloseTo(0.9, 9);
    expect(s.match).toBe(false);
    const near = scoreFrame(features(asJoint(figure({ ...t, lFore: 125 }, 'full'))), t); // 35° off: close
    expect(near.match).toBe(true);
  });

  it('a wrong limb by 30° costs half a feature; past the wrap too', () => {
    const t: Targets = { lFore: 175 };
    expect(scoreFrame({ lFore: -155 } as never, t).score).toBeCloseTo(0.5, 9);
  });

  it('upper body ignores the legs and torso, full body scores them', () => {
    const upright = figure(T('full'), 'full');
    const star = figure({ ...T('full'), lThigh: 40, rThigh: -40 }, 'full');
    expect(scoreFrame(features(asJoint(star)), T('upper')).score).toBe(1);
    expect(scoreFrame(features(asJoint(star)), T('full')).score).toBeLessThan(scoreFrame(features(asJoint(upright)), T('full')).score);
  });
});

/** Samples every 33 ms from `from` to `to` (inclusive), all with `score`, optionally skipping some. */
function samples(from: number, to: number, score = 1): Sample[] {
  const out: Sample[] = [];
  for (let n = 0; Math.round(from + (n * 100) / 3) <= to; n++) out.push(sample(Math.round(from + (n * 100) / 3), score, [['lUpper', score === 1 ? 0 : 30]]));
  return out;
}

describe('the hold', () => {
  it('needs 400 ms of matching frames', () => {
    expect(bestHold(samples(0, 400), -1000, 1000)).not.toBeNull();
    expect(bestHold(samples(0, 366), -1000, 1000)).toBeNull();
  });

  it('allows gaps up to 120 ms, not more', () => {
    const at = (ts: number[]) => ts.map((t) => sample(t, 1));
    expect(bestHold(at([0, 100, 220, 340, 400]), 0, 1000)).toMatchObject({ start: 0, end: 400 });
    expect(bestHold(at([0, 100, 221, 341, 400]), 0, 1000)).toBeNull();
    expect(GAP_MS).toBe(120);
  });

  it('survives a wrist missing one frame in three', () => {
    // Every third frame doesn't match (an absent wrist scores 0 on its feature): the gaps are 67 ms.
    const s = samples(0, 600).map((x, n) => (n % 3 === 0 ? { ...x, score: 0.6, match: false } : x));
    expect(bestHold(s, 0, 1000)).not.toBeNull();
  });

  it('counts only frames inside the window', () => {
    const s = samples(0, 1000);
    expect(bestHold(s, 700, 1000)).toBeNull(); // 300 ms inside
    expect(bestHold(s, 500, 1000)).toMatchObject({ start: 500, end: 1000, frames: 16 });
  });

  it('picks the best quality and grades it', () => {
    const s = [...samples(0, 500, 0.8), ...samples(1000, 1500, 0.95)];
    const h = bestHold(s, 0, 2000)!;
    expect(h.start).toBeCloseTo(1000, 6);
    expect(gradeOf(h)).toBe('perfect');
    expect(gradeOf(bestHold(samples(0, 500, 0.8), 0, 2000))).toBe('good');
    expect(gradeOf(null)).toBe('miss');
    expect(HOLD_MS).toBe(400);
  });

  it('names the worst feature', () => {
    const s = samples(0, 500).map((x) => ({ ...x, errors: [['lUpper', 5], ['rFore', 18]] as Sample['errors'] }));
    expect(bestHold(s, 0, 1000)!.worst).toEqual(['rFore', 18]);
  });

  it('colours the limbs from the best frame', () => {
    const s: Sample[] = [sample(0, 0.5, [['lUpper', 50], ['lFore', null]])];
    expect(limbGrades(s, -1, 1, null)).toEqual(['off', 'absent']);
    expect(limbGrades(s, 5, 6, null)).toBeNull();
  });

  it('points: 100 Perfect, 60 Good, 0 Miss, plus 10 per streak up to 50', () => {
    expect(pointsFor('perfect', 0)).toBe(100);
    expect(pointsFor('good', 2)).toBe(80);
    expect(pointsFor('perfect', 9)).toBe(150);
    expect(pointsFor('miss', 5)).toBe(0);
    expect(maxScore()).toBe(1650);
  });
});

describe('the library', () => {
  it.each(['full', 'upper'] as const)('%s: every pose scores Perfect against itself and keeps the scoring joints inside the picture', (mode) => {
    for (const i of modePoses(mode)) {
      const t = targetsFor(POSES[i]!, mode)!;
      const pts = figure(t, mode);
      expect(scoreFrame(features(asJoint(pts)), t).score, POSES[i]!.id).toBe(1);
      for (const j of SCORING_JOINTS[mode]) {
        const [x, y] = pts[j]!;
        expect(x > 0.03 && x < 0.97 && y > 0.03 && y < 0.97, `${POSES[i]!.id} ${j} ${x},${y}`).toBe(true);
      }
      // Tracked, so no pose can pause the game.
      expect(isTracked(asJoint(pts), mode)).toBe(true);
    }
  });

  it.each(['full', 'upper'] as const)('%s: no two poses match each other', (mode) => {
    const ids = modePoses(mode);
    for (const a of ids)
      for (const b of ids) {
        if (a === b) continue;
        const s = scoreFrame(features(asJoint(figure(targetsFor(POSES[a]!, mode)!, mode))), targetsFor(POSES[b]!, mode)!);
        expect(s.match, `${POSES[a]!.id} as ${POSES[b]!.id} (${s.score})`).toBe(false);
      }
  });

  it.each(['full', 'upper'] as const)('%s: standing still (arms hanging 0-20° out) matches no pose', (mode) => {
    for (const out of [0, 10, 20]) {
      const rest = features(asJoint(figure({ lUpper: out, lFore: out, rUpper: -out, rFore: -out, shoulders: 0, torso: 180, lThigh: 0, lShin: 0, rThigh: 0, rShin: 0 }, mode)));
      for (const i of modePoses(mode)) {
        const s = scoreFrame(rest, targetsFor(POSES[i]!, mode)!);
        expect(s.match, `rest ${out}° as ${POSES[i]!.id} (${s.score})`).toBe(false);
      }
    }
  });

    it('has 9 upper-body and 11 full-body versions; Star and Hands on hips are full only', () => {
    expect(modePoses('upper')).toHaveLength(9);
    expect(modePoses('full')).toHaveLength(11);
    expect(targetsFor(pose('star'), 'upper')).toBeNull();
    expect(targetsFor(pose('hips'), 'upper')).toBeNull();
  });
});

describe('calibration', () => {
  it.each(['full', 'upper'] as const)('%s: a T at standard sizes passes, and measures them', (mode) => {
    const r = checkT(frameOf(figure(T(mode), mode)), mode);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.tilt).toBeCloseTo(0, 6);
      expect(r.prop.upperArm).toBeCloseTo(STANDARD.upperArm, 6);
    }
  });

  it('names each failing check', () => {
    const full = figure(T('full'), 'full');
    const noFeet = { ...full };
    delete noFeet.leftAnkle;
    expect(checkT(frameOf(noFeet), 'full')).toMatchObject({ ok: false, why: 'feet', joint: 'leftAnkle' });
    const noWrist = { ...full };
    delete noWrist.rightWrist;
    expect(checkT(frameOf(noWrist), 'full')).toMatchObject({ ok: false, why: 'missing', joint: 'rightWrist' });
    expect(checkT(frameOf({}, 0), 'full')).toMatchObject({ why: 'nobody' });
    expect(checkT(frameOf(tilted(full, 12)), 'full')).toMatchObject({ why: 'tilt' });
    expect(checkT(frameOf(figure(targetsFor(pose('goalpost'), 'full')!, 'full')), 'full')).toMatchObject({ why: 'arms' });
    // Too close: everything twice as big.
    const big = { ...STANDARD };
    for (const k of Object.keys(big) as (keyof typeof big)[]) big[k] *= 1.6;
    expect(checkT(frameOf(figure(T('full'), 'full', big)), 'full')).toMatchObject({ ok: false });
    // Too far: a third of the size.
    const small = { ...STANDARD };
    for (const k of Object.keys(small) as (keyof typeof small)[]) small[k] /= 3;
    expect(checkT(frameOf(figure(T('full'), 'full', small)), 'full')).toMatchObject({ why: 'far' });
    expect(checkT(frameOf(figure(T('upper'), 'upper', small)), 'upper')).toMatchObject({ why: 'far' });
    // No room above the head: standing high in the picture.
    expect(checkT(frameOf(figure(T('upper'), 'upper', STANDARD, { x: 0.5, y: 0.16 })), 'upper')).toMatchObject({ why: 'headroom' });
    // At the edge.
    expect(checkT(frameOf(figure(T('upper'), 'upper', STANDARD, { x: 0.36, y: 0.4 })), 'upper')).toMatchObject({ why: 'edge' });
  });

  it('a T held for a second calibrates, a gap over 120 ms starts it again, and a tilt under 10° is measured', () => {
    const c = new TCalibrator('full');
    const good = frameOf(tilted(figure(T('full'), 'full'), 6));
    const bad = frameOf({}, 0);
    let t = 0;
    for (; t < 600; t += 33) expect(c.feed(good, t)).toBeNull();
    for (let k = 0; k < 5; k++, t += 33) c.feed(bad, t); // 165 ms of nobody: the hold breaks
    expect(c.progress).toBe(0);
    expect(c.why?.check).toBe('nobody');
    let cal = null;
    const start = t;
    for (; !cal && t < start + 2000; t += 33) cal = c.feed(good, t);
    expect(t - start).toBeGreaterThanOrEqual(CAL_HOLD_MS);
    expect(cal!.tilt).toBeCloseTo(6, 1);
    expect(c.mostFrequent).toBe('nobody');
  });
});

describe('pacing', () => {
  it('uses the levels at the default budget, and lengthens them for a larger one', () => {
    expect(paceFor(0, DEFAULT_BUDGET_MS)).toEqual(LEVELS[0]);
    expect(paceFor(11, DEFAULT_BUDGET_MS)).toEqual(LEVELS[2]);
    const slow = paceFor(11, 600);
    expect(slow.window).toBe(400 + 3 * 600);
    expect(slow.visible).toBe(slow.window + 1500);
    expect(slow.gap).toBeGreaterThan(slow.window + decideAfter(600));
    for (let i = 0; i < GAME_LENGTH; i++) {
      const p = paceFor(i, 150);
      expect(p.window).toBeGreaterThanOrEqual(LEVELS[2].window);
    }
  });

  it('a game starts with T and Reach, uses only the mode’s poses and never repeats one back to back', () => {
    for (const mode of ['full', 'upper'] as const)
      for (let seed = 1; seed < 50; seed++) {
        const s = sequence(mode, seed);
        expect(s).toHaveLength(GAME_LENGTH);
        expect(s.slice(0, 2)).toEqual([poseIndex('t'), poseIndex('reach')]);
        for (let i = 1; i < s.length; i++) expect(s[i]).not.toBe(s[i - 1]);
        expect(s.every((p) => modePoses(mode).includes(p))).toBe(true);
      }
  });

  it('places figures where the mode anchors them', () => {
    expect(figure(T('full'), 'full').root).toEqual([ANCHOR.full.x, ANCHOR.full.y]);
    expect(figure(T('upper'), 'upper').neck).toEqual([ANCHOR.upper.x, ANCHOR.upper.y]);
  });
});
