/**
 * The mapping table (`docs/specs/198-conductor.md`, "The mapping"), as one function from a frame's
 * signals to the sound's parameters and the particles'. Pure: the desktop hands the sound part to the
 * synth and the visual part to the particle field.
 */
import {
  bedCutoff,
  emitRate,
  HARMONY_STEPS,
  harmonyVoices,
  heightNorm,
  hueOf,
  leftNotes,
  loudnessDb,
  panOf,
  PIECES,
  pulseDensity,
  Quantiser,
  rightNotes,
  speedNorm,
  swayNorm,
  toScreen,
  voiceCutoff,
} from './music';
import type { Hand, Signals } from './signals';

export interface HandOut {
  on: boolean;
  back: boolean;
  note: number;
  harmony: number[];
  gainDb: number;
  cutoff: number;
  pan: number;
  /** Visual: the attractor on the screen (0-1, y down), its pull (0-1), emission per second and hue. */
  at: { x: number; y: number };
  pull: number;
  emit: number;
  hue: number;
}

export interface Mapped {
  L: HandOut;
  R: HandOut;
  bedCutoff: number;
  swayN: number;
  density: number;
  /** Visual: the field's width around the hands (1-4.5 body units → 0-1), glow (1-1.6), speed (0-1). */
  width: number;
  glow: number;
  speed: number;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export class Mapper {
  private qL = new Quantiser();
  private qR = new Quantiser();
  private density = 0;
  private wasOn = { L: false, R: false };

  map(s: Signals, piece: number, sec: number): Mapped {
    const p = PIECES[piece]!;
    const swayN = swayNorm(s.sway);
    const hand = (side: 'L' | 'R', h: Hand, notes: number[], q: Quantiser): HandOut => {
      const hn = heightNorm(h.h);
      const sn = speedNorm(h.v);
      const i = q.pick(hn, notes.length);
      const extra = side === 'R' ? HARMONY_STEPS.slice(0, harmonyVoices(s.spread)).map((k) => notes[Math.min(notes.length - 1, i + k)]!) : [];
      const on = h.present;
      const back = on && !this.wasOn[side];
      this.wasOn[side] = on;
      if (!on) q.reset();
      return {
        on,
        back,
        note: notes[i]!,
        harmony: extra,
        gainDb: loudnessDb(sn),
        cutoff: voiceCutoff(hn),
        pan: panOf(h.x),
        at: toScreen(h.x, h.h),
        pull: on ? 0.3 + 0.7 * sn : 0,
        emit: on ? emitRate(sn) : 0,
        hue: hueOf(p, hn, swayN),
      };
    };
    const L = hand('L', s.L, leftNotes(p, sec), this.qL);
    const R = hand('R', s.R, rightNotes(p, sec), this.qR);
    this.density = pulseDensity(s.energy, this.density);
    return {
      L,
      R,
      bedCutoff: bedCutoff(heightNorm(s.meanH)),
      swayN,
      density: this.density,
      width: clamp01((s.spread - 1) / 3.5),
      glow: 1 + 0.6 * heightNorm(s.meanH),
      speed: clamp01(s.energy / 6),
    };
  }
}
