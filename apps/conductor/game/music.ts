/**
 * The music's rules and the mapping's curves (`docs/specs/198-conductor.md`, "The mapping" and
 * "Sound design"). Pure numbers: no Web Audio here, so the tests check every note. Can't play wrong:
 * the left hand plays only the current chord's tones; the right hand plays the piece's pentatonic
 * scale less any note a semitone from a tone of the chord.
 */

export interface Chord {
  name: string;
  /** Pitch classes, root first (0 = C). */
  pcs: number[];
}

export interface Piece {
  name: string;
  /** The right hand's scale, as pitch classes. */
  scale: number[];
  scaleName: string;
  bpm: number;
  chords: Chord[];
  /** Hue (degrees) for a low hand and a high hand. */
  hues: [number, number];
  palette: string;
}

export const SECTIONS = 4;

const C = (name: string, ...pcs: number[]): Chord => ({ name, pcs });

export const PIECES: Piece[] = [
  { name: 'Dawn', scale: [0, 2, 4, 7, 9], scaleName: 'C major pentatonic', bpm: 72, chords: [C('C', 0, 4, 7), C('Am', 9, 0, 4), C('F', 5, 9, 0), C('G', 7, 11, 2)], hues: [35, -20], palette: 'amber → rose' },
  { name: 'Tide', scale: [9, 0, 2, 4, 7], scaleName: 'A minor pentatonic', bpm: 84, chords: [C('Am', 9, 0, 4), C('F', 5, 9, 0), C('C', 0, 4, 7), C('G', 7, 11, 2)], hues: [225, 170], palette: 'deep blue → teal' },
  { name: 'Embers', scale: [2, 5, 7, 9, 0], scaleName: 'D minor pentatonic', bpm: 60, chords: [C('Dm', 2, 5, 9), C('B♭', 10, 2, 5), C('F', 5, 9, 0), C('C', 0, 4, 7)], hues: [5, -80], palette: 'red → violet' },
];

/** The left hand's lowest note (C3) and the right hand's (C4), MIDI. Both span two octaves. */
export const LEFT_LOW = 48;
export const RIGHT_LOW = 60;
export const OCTAVES = 2;

const pc = (n: number) => ((n % 12) + 12) % 12;
const semitoneApart = (a: number, b: number) => {
  const d = pc(a - b);
  return d === 1 || d === 11;
};

/** Every MIDI note from `low` up to `low + 12·octaves` (inclusive) whose pitch class is in `pcs`. */
export function notesIn(pcs: number[], low: number, octaves = OCTAVES): number[] {
  const out: number[] = [];
  for (let n = low; n <= low + 12 * octaves; n++) if (pcs.includes(pc(n))) out.push(n);
  return out;
}

/** The left hand's notes for a section: the chord's tones over two octaves. */
export function leftNotes(piece: Piece, sec: number): number[] {
  return notesIn(piece.chords[sec % SECTIONS]!.pcs, LEFT_LOW).slice(0, 6);
}

/** The right hand's notes for a section: the scale less any note a semitone from a chord tone. */
export function rightNotes(piece: Piece, sec: number): number[] {
  const chord = piece.chords[sec % SECTIONS]!.pcs;
  return notesIn(
    piece.scale.filter((s) => !chord.some((c) => semitoneApart(s, c))),
    RIGHT_LOW,
  );
}

/** The bed's three tones for a section, around the octave below middle C. */
export function bedNotes(piece: Piece, sec: number): number[] {
  return piece.chords[sec % SECTIONS]!.pcs.map((p) => 48 + pc(p) + (pc(p) < 5 ? 12 : 0));
}

export const midiHz = (n: number) => 440 * 2 ** ((n - 69) / 12);

/**
 * Picks a step from a position (0-1) with hysteresis: the step changes only when the position is
 * `HYSTERESIS` of a step past the boundary, so a hand resting on one doesn't flutter.
 */
export const HYSTERESIS = 0.3;
export class Quantiser {
  index: number | null = null;

  pick(p: number, steps: number): number {
    const pos = Math.max(0, Math.min(1, p)) * (steps - 1);
    const near = Math.round(pos);
    if (this.index === null || this.index >= steps) this.index = near;
    else if (Math.abs(pos - this.index) > 0.5 + HYSTERESIS) this.index = near;
    return this.index;
  }

  reset() {
    this.index = null;
  }
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Wrist height −1.5…1.6 body units → 0…1. */
export const heightNorm = (h: number) => clamp01((h + 1.5) / 3.1);
/** Wrist speed 0.2…4 u/s → 0…1, square-root curve. */
export const speedNorm = (v: number) => Math.sqrt(clamp01((v - 0.2) / 3.8));
/** The hand's voice loudness: −36 dB (slow, never off while seen) to −6 dB. */
export const loudnessDb = (sn: number) => -36 + 30 * clamp01(sn);
export const dbGain = (db: number) => 10 ** (db / 20);
/** The voice's low-pass, 400 Hz…6 kHz, exponential in height. */
export const voiceCutoff = (hn: number) => 400 * 15 ** clamp01(hn);
/** The bed's low-pass, 300 Hz…2.5 kHz, from the hands' mean height. */
export const bedCutoff = (meanHn: number) => 300 * (2500 / 300) ** clamp01(meanHn);
/** Stereo pan from mirrored x (−2.5…2.5 body units) → −0.8…0.8. */
export const panOf = (x: number) => 0.8 * Math.max(-1, Math.min(1, x / 2.5));
/** Particle emission at a hand, per second. */
export const emitRate = (sn: number) => 300 * clamp01(sn);
/** Spread → extra right-hand voices: a third above past 2, a sixth above past 3.2. */
export const harmonyVoices = (spread: number) => (spread > 3.2 ? 2 : spread > 2 ? 1 : 0);
/** Harmony intervals above the right hand's note, in its own steps (a third, a sixth). */
export const HARMONY_STEPS = [2, 4];
/** Sway 0…1.5 u/s → a palette hue shift of up to 40°, and up to 6 dB more reverb. */
export const swayNorm = (sway: number) => clamp01(sway / 1.5);

/** A hand's position on the screen (0-1, y down), mirrored x already. */
export function toScreen(x: number, h: number): { x: number; y: number } {
  return { x: clamp01((x + 2.5) / 5), y: 1 - clamp01((h + 1.8) / 3.8) };
}

/** The hue for a height in a piece, with the sway's shift. */
export function hueOf(piece: Piece, hn: number, swayN = 0): number {
  const [lo, hi] = piece.hues;
  return (((lo + (hi - lo) * clamp01(hn) + 40 * clamp01(swayN)) % 360) + 360) % 360;
}

/** The pulse's density (plucks per beat: 0, 1 or 2) from energy 0…6 u/s, with hysteresis. */
export const PULSE_UP = [0.25, 0.6];
export const PULSE_HYST = 0.05;
export function pulseDensity(energy: number, current: number): number {
  const e = clamp01(energy / 6);
  let d = current;
  while (d < 2 && e > PULSE_UP[d]! + PULSE_HYST) d++;
  while (d > 0 && e < PULSE_UP[d - 1]! - PULSE_HYST) d--;
  return d;
}

/** The bed's level per state, dB (rest is 12 dB under playing; paused holds a soft drone). */
export const BED_DB = { playing: -18, rest: -30, paused: -30, ready: -Infinity } as const;
/** The pulse's level per state, dB (none when paused or ready). */
export const PULSE_DB = { playing: -16, rest: -28, paused: -Infinity, ready: -Infinity } as const;
/** The crescendo's most: +6 dB on the master, +3 dB on the reverb. */
export const CRESCENDO_DB = 6;
