import { describe, expect, it } from 'vitest';
import { Mapper } from '../game/mapping';
import {
  bedNotes,
  harmonyVoices,
  heightNorm,
  leftNotes,
  loudnessDb,
  pulseDensity,
  PIECES,
  Quantiser,
  rightNotes,
  SECTIONS,
  speedNorm,
  toScreen,
  voiceCutoff,
} from '../game/music';
import { sig } from './helpers';

const pc = (n: number) => ((n % 12) + 12) % 12;

describe('can’t play wrong', () => {
  for (const p of PIECES)
    for (let sec = 0; sec < SECTIONS; sec++) {
      const chord = p.chords[sec]!;
      it(`${p.name}, ${chord.name}: the left hand plays only chord tones; the right hand nothing a semitone from one`, () => {
        const L = leftNotes(p, sec);
        expect(L).toHaveLength(6);
        expect(L.every((n) => chord.pcs.includes(pc(n)))).toBe(true);
        const R = rightNotes(p, sec);
        expect(R.every((n) => p.scale.includes(pc(n)))).toBe(true);
        for (const n of R) for (const c of chord.pcs) expect([1, 11]).not.toContain(pc(n - c));
        // At least 4 notes per octave remain, over two octaves.
        expect(R.length).toBeGreaterThanOrEqual(8);
        expect(R.length).toBeLessThanOrEqual(11);
        expect(bedNotes(p, sec).map(pc).sort()).toEqual([...chord.pcs].sort());
      });
    }

  it('the pieces are the spec’s: keys, tempi and progressions', () => {
    expect(PIECES.map((p) => [p.name, p.bpm, p.chords.map((c) => c.name).join(' ')])).toEqual([
      ['Dawn', 72, 'C Am F G'],
      ['Tide', 84, 'Am F C G'],
      ['Embers', 60, 'Dm B♭ F C'],
    ]);
  });
});

describe('the quantiser', () => {
  it('a hand jittering on a boundary doesn’t flutter between notes', () => {
    const q = new Quantiser();
    const steps = 10;
    const boundary = 2.5 / 9; // between steps 2 and 3
    const picks = new Set<number>();
    for (let n = 0; n < 200; n++) picks.add(q.pick(boundary + (n % 2 ? 0.02 : -0.02), steps));
    expect(picks.size).toBe(1);
  });

  it('moves once the hand is 0.3 of a step past the boundary', () => {
    const q = new Quantiser();
    expect(q.pick(2 / 9, 10)).toBe(2);
    expect(q.pick(2.75 / 9, 10)).toBe(2);
    expect(q.pick(2.85 / 9, 10)).toBe(3);
    expect(q.pick(0, 10)).toBe(0);
    expect(q.pick(1, 10)).toBe(9);
  });
});

describe('the curves', () => {
  it('loudness rises steadily with speed and never goes silent while seen', () => {
    const vs = [0, 0.2, 0.5, 1, 2, 3, 4, 8];
    const db = vs.map((v) => loudnessDb(speedNorm(v)));
    for (let i = 1; i < db.length; i++) expect(db[i]!).toBeGreaterThanOrEqual(db[i - 1]!);
    expect(db[0]).toBe(-36);
    expect(db.at(-1)).toBe(-6);
  });

  it('height sets brightness from 400 Hz to 6 kHz', () => {
    expect(voiceCutoff(heightNorm(-3))).toBeCloseTo(400);
    expect(voiceCutoff(heightNorm(3))).toBeCloseTo(6000);
  });

  it('spread adds a third past 2 u and a sixth past 3.2 u', () => {
    expect([1, 2, 2.01, 3.2, 3.21, 4.5].map(harmonyVoices)).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it('the pulse’s density steps at 0.25 and 0.6 of the energy, with hysteresis', () => {
    expect(pulseDensity(0, 0)).toBe(0);
    expect(pulseDensity(6 * 0.31, 0)).toBe(1);
    expect(pulseDensity(6 * 0.22, 1)).toBe(1);
    expect(pulseDensity(6 * 0.19, 1)).toBe(0);
    expect(pulseDensity(6, 0)).toBe(2);
  });

  it('hands map onto the screen mirrored, shoulders a little below the middle', () => {
    expect(toScreen(-2.5, 2)).toEqual({ x: 0, y: 0 });
    expect(toScreen(2.5, -1.8)).toEqual({ x: 1, y: 1 });
    expect(toScreen(0, 0).y).toBeCloseTo(1 - 1.8 / 3.8);
  });
});

describe('the mapping', () => {
  it('higher is higher, faster is louder, wider is richer', () => {
    const m = new Mapper();
    const low = m.map(sig({ h: -1, v: 0.3 }, { h: -1, v: 0.3, x: 0.5 }, { spread: 1.3, energy: 0.6 }), 0, 0);
    const m2 = new Mapper();
    const high = m2.map(sig({ h: 1.4, v: 3 }, { h: 1.4, v: 3, x: 2.2 }, { spread: 3.5, energy: 6 }), 0, 0);
    expect(high.L.note).toBeGreaterThan(low.L.note);
    expect(high.R.note).toBeGreaterThan(low.R.note);
    expect(high.R.gainDb).toBeGreaterThan(low.R.gainDb);
    expect(high.R.cutoff).toBeGreaterThan(low.R.cutoff);
    expect(low.R.harmony).toHaveLength(0);
    expect(high.R.harmony).toHaveLength(2);
    expect(high.R.emit).toBeGreaterThan(low.R.emit);
    expect(high.density).toBe(2);
    expect(high.R.pan).toBeGreaterThan(low.R.pan);
    expect(high.L.note).toBeLessThan(high.R.note); // the left hand is the lower voice
  });

  it('a missing hand is off: no pull, no emission; back, it’s marked so it fades in', () => {
    const m = new Mapper();
    m.map(sig({ h: 0 }, { h: 0 }), 0, 0);
    const gone = m.map(sig({ h: 0 }, { present: false, missingMs: 400 }), 0, 0);
    expect([gone.R.on, gone.R.pull, gone.R.emit]).toEqual([false, 0, 0]);
    const back = m.map(sig({ h: 0 }, { h: 0.5 }), 0, 0);
    expect([back.R.on, back.R.back]).toEqual([true, true]);
    expect(m.map(sig({ h: 0 }, { h: 0.5 }), 0, 0).R.back).toBe(false);
  });

  it('a new section changes the notes under the hands to the new chord', () => {
    const m = new Mapper();
    const s = sig({ h: 0.3 }, { h: 0.3 });
    const a = m.map(s, 0, 0);
    const b = m.map(s, 0, 2);
    expect(PIECES[0]!.chords[0]!.pcs).toContain(pc(a.L.note));
    expect(PIECES[0]!.chords[2]!.pcs).toContain(pc(b.L.note));
  });
});
