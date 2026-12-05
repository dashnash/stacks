/**
 * The sound (`docs/specs/198-conductor.md`, "Sound design"): everything synthesised with Web Audio
 * nodes, no samples. A fixed graph, built once: two hand voices (triangle + a sine an octave up,
 * through a low-pass, a gain and a pan; the right hand has two harmony oscillators), a bed (the
 * chord's three tones, two detuned saws each), a pulse of short plucks on an eighth-note grid
 * scheduled 100 ms ahead, a generated reverb, and a limiter on the master. Parameters change once
 * per incoming frame with `setTargetAtTime`; the hands never wait for the grid.
 */
import { BED_DB, bedNotes, CRESCENDO_DB, dbGain, midiHz, notesIn, PIECES, PULSE_DB, SECTIONS } from '../../game/music';
import type { ConductState } from '../../game/protocol';

/** The hands' loudness ramp (it reaches 63% after one time constant): part of the sound's latency. */
export const GAIN_TAU_S = 0.02;
const GLIDE_TAU_S = 0.025;
const LOOKAHEAD_S = 0.1;
export const SCHEDULE_EVERY_MS = 25;
const REVERB_S = 2.5;

export interface HandParams {
  /** Seen, or held through a short drop. */
  on: boolean;
  /** Back after a real gap (fades in faster, no glide). */
  back: boolean;
  note: number;
  /** Extra notes above (right hand only), MIDI. */
  harmony: number[];
  gainDb: number;
  cutoff: number;
  pan: number;
}

export interface MusicFrame {
  L: HandParams;
  R: HandParams;
  bedCutoff: number;
  swayN: number;
  /** Plucks per beat, 0-2. */
  density: number;
}

/** The browser's audio facts, for the run log (seconds; null when the browser doesn't say). */
export interface AudioFacts {
  sampleRate: number;
  base: number | null;
  output: number | null;
  state: string;
}

/** Can this browser make sound at all? */
export function audioCtor(): (new (o?: AudioContextOptions) => AudioContext) | null {
  const w = (typeof window !== 'undefined' ? window : {}) as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Create and resume the context. Call it **inside a click handler**: browsers keep a context made
 * without a user gesture suspended (Chrome, Firefox) and Safari may interrupt one; `resume()` from
 * the click is what lets it run.
 */
export function startContext(): AudioContext | null {
  const Ctor = audioCtor();
  if (!Ctor) return null;
  const ctx = new Ctor({ latencyHint: 'interactive' });
  void ctx.resume().catch(() => {});
  return ctx;
}

/** A tiny seeded random, so the reverb's impulse is the same every time. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

interface Voice {
  oscs: OscillatorNode[];
  harm: { osc: OscillatorNode; gain: GainNode }[];
  filter: BiquadFilterNode;
  gain: GainNode;
  pan: StereoPannerNode;
  /** The last gain target (for sustain). */
  level: number;
  held: boolean;
}

export class Synth {
  readonly master: GainNode;
  readonly swell: GainNode;
  readonly limiter: DynamicsCompressorNode;
  private readonly reverb: ConvolverNode;
  private readonly reverbSend: GainNode;
  private readonly voices: { L: Voice; R: Voice };
  private readonly bed: { a: OscillatorNode; b: OscillatorNode; pa: StereoPannerNode; pb: StereoPannerNode }[];
  private readonly bedFilter: BiquadFilterNode;
  private readonly bedGain: GainNode;
  private readonly pulseGain: GainNode;
  private st: ConductState = 'ready';
  private piece = 0;
  private sec = 0;
  private density = 0;
  private nextEighth = 0;
  private eighth = 0;
  private volume = 0.7;
  private muted = false;
  private sustain = false;
  private crescendo = false;
  private swayN = 0;
  /** Plucks started (the tests count them). */
  plucks = 0;

  constructor(readonly ctx: AudioContext) {
    const c = ctx;
    this.limiter = c.createDynamicsCompressor();
    this.limiter.threshold.value = -6;
    this.limiter.ratio.value = 12;
    this.limiter.knee.value = 0;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.25;
    this.limiter.connect(c.destination);
    this.swell = c.createGain();
    this.swell.connect(this.limiter);
    this.master = c.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(this.swell);

    this.reverb = c.createConvolver();
    this.reverb.buffer = this.impulse();
    this.reverbSend = c.createGain();
    this.reverbSend.gain.value = 0.25;
    this.reverbSend.connect(this.reverb);
    this.reverb.connect(this.master);

    const voice = (harmony: number): Voice => {
      const filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1200;
      const gain = c.createGain();
      gain.gain.value = 0;
      const pan = c.createStereoPanner();
      filter.connect(gain).connect(pan);
      pan.connect(this.master);
      pan.connect(this.reverbSend);
      const tri = c.createOscillator();
      tri.type = 'triangle';
      const sine = c.createOscillator();
      sine.type = 'sine';
      const sineGain = c.createGain();
      sineGain.gain.value = dbGain(-12);
      tri.connect(filter);
      sine.connect(sineGain).connect(filter);
      const harm = Array.from({ length: harmony }, () => {
        const osc = c.createOscillator();
        osc.type = 'triangle';
        const g = c.createGain();
        g.gain.value = 0;
        osc.connect(g).connect(filter);
        return { osc, gain: g };
      });
      const oscs = [tri, sine];
      for (const o of [...oscs, ...harm.map((h) => h.osc)]) o.start();
      return { oscs, harm, filter, gain, pan, level: 0, held: false };
    };
    this.voices = { L: voice(0), R: voice(2) };

    this.bedFilter = c.createBiquadFilter();
    this.bedFilter.type = 'lowpass';
    this.bedFilter.frequency.value = 800;
    this.bedGain = c.createGain();
    this.bedGain.gain.value = 0;
    this.bedFilter.connect(this.bedGain);
    this.bedGain.connect(this.master);
    this.bedGain.connect(this.reverbSend);
    this.bed = bedNotes(PIECES[0]!, 0).map((n) => {
      const mk = (detune: number, panBy: number) => {
        const o = c.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = midiHz(n);
        o.detune.value = detune;
        const p = c.createStereoPanner();
        p.pan.value = panBy;
        o.connect(p).connect(this.bedFilter);
        o.start();
        return { o, p };
      };
      const a = mk(-7, -0.2);
      const b = mk(7, 0.2);
      return { a: a.o, b: b.o, pa: a.p, pb: b.p };
    });

    this.pulseGain = c.createGain();
    this.pulseGain.gain.value = 0;
    this.pulseGain.connect(this.master);
    this.pulseGain.connect(this.reverbSend);
  }

  private impulse(): AudioBuffer {
    const sr = this.ctx.sampleRate;
    const len = Math.round(sr * REVERB_S);
    const buf = this.ctx.createBuffer(2, len, sr);
    const r = rng(198);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (r() * 2 - 1) * (1 - i / len) ** 3;
    }
    return buf;
  }

  facts(): AudioFacts {
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const c = this.ctx as AudioContext & { outputLatency?: number; baseLatency?: number };
    return { sampleRate: c.sampleRate, base: num(c.baseLatency), output: num(c.outputLatency), state: c.state };
  }

  /** The time from scheduling a change to hearing it, ms: the ramp plus the context's latencies (what's known). */
  outMs(): number {
    const f = this.facts();
    return (GAIN_TAU_S + (f.base ?? 0) + (f.output ?? 0)) * 1000;
  }

  private now() {
    return this.ctx.currentTime;
  }

  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.now(), 0.05);
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.setVolume(this.volume);
  }

  /** The piece and section: the bed glides to the new chord over about 400 ms. */
  setSection(piece: number, sec: number) {
    if (piece === this.piece && sec === this.sec) return;
    const changedPiece = piece !== this.piece;
    this.piece = piece;
    this.sec = sec % SECTIONS;
    const notes = bedNotes(PIECES[piece]!, this.sec);
    const t = this.now();
    this.bed.forEach((b, i) => {
      const hz = midiHz(notes[i]!);
      b.a.frequency.setTargetAtTime(hz, t, 0.13);
      b.b.frequency.setTargetAtTime(hz, t, 0.13);
    });
    if (changedPiece) this.eighth = 0;
  }

  setState(st: ConductState) {
    if (st === this.st) return;
    const was = this.st;
    this.st = st;
    const t = this.now();
    const tau = st === 'playing' ? 0.5 : st === 'rest' ? 0.5 : st === 'paused' ? 2 : 1.3;
    this.bedGain.gain.setTargetAtTime(dbGain(BED_DB[st]), t, tau);
    this.pulseGain.gain.setTargetAtTime(dbGain(PULSE_DB[st]), t, st === 'paused' ? 0.3 : 0.5);
    if (st !== 'playing') {
      this.sustain = false;
      this.setCrescendo(false);
      for (const v of Object.values(this.voices)) {
        v.held = false;
        v.gain.gain.setTargetAtTime(0, t, 0.5);
      }
    }
    if (st === 'playing' && was !== 'playing') this.nextEighth = Math.max(this.nextEighth, t + 0.05);
  }

  setCrescendo(on: boolean) {
    if (on === this.crescendo) return;
    this.crescendo = on;
    this.swell.gain.setTargetAtTime(on ? dbGain(CRESCENDO_DB) : 1, this.now(), on ? 0.7 : 1);
    this.sendLevel();
  }

  private sendLevel() {
    const db = 6 * this.swayN + (this.crescendo ? 3 : 0);
    this.reverbSend.gain.setTargetAtTime(0.25 * dbGain(db), this.now(), 0.3);
  }

  setSustain(on: boolean) {
    if (on === this.sustain) return;
    this.sustain = on;
    const t = this.now();
    for (const v of Object.values(this.voices)) {
      v.held = on;
      // Hold the note at its loudness, then fade 12 dB over about 8 s.
      if (on) v.gain.gain.setTargetAtTime(v.level * dbGain(-12), t, 2.5);
    }
  }

  /** One incoming frame's parameters (≤ 30/s). */
  apply(f: MusicFrame) {
    const t = this.now();
    const playing = this.st === 'playing';
    for (const side of ['L', 'R'] as const) {
      const v = this.voices[side];
      const p = f[side];
      v.filter.frequency.setTargetAtTime(p.cutoff, t, 0.05);
      v.pan.pan.setTargetAtTime(p.pan, t, 0.05);
      if (!playing) continue;
      if (!p.on) {
        v.level = 0;
        v.held = false;
        v.gain.gain.setTargetAtTime(0, t, 0.4);
        continue;
      }
      if (v.held) continue;
      const hz = midiHz(p.note);
      for (const [i, o] of v.oscs.entries()) {
        const target = i === 0 ? hz : hz * 2;
        if (p.back) o.frequency.setValueAtTime(target, t);
        else o.frequency.setTargetAtTime(target, t, GLIDE_TAU_S);
      }
      v.harm.forEach((h, i) => {
        const n = p.harmony[i];
        if (n !== undefined) h.osc.frequency.setTargetAtTime(midiHz(n), t, GLIDE_TAU_S);
        h.gain.gain.setTargetAtTime(n === undefined ? 0 : 0.5, t, 0.05);
      });
      v.level = dbGain(p.gainDb);
      v.gain.gain.setTargetAtTime(v.level, t, p.back ? 0.1 : GAIN_TAU_S);
    }
    this.bedFilter.frequency.setTargetAtTime(f.bedCutoff, t, 0.08);
    if (Math.abs(f.swayN - this.swayN) > 0.02) {
      this.swayN = f.swayN;
      const w = 0.2 + 0.6 * f.swayN;
      for (const b of this.bed) {
        b.pa.pan.setTargetAtTime(-w, t, 0.3);
        b.pb.pan.setTargetAtTime(w, t, 0.3);
      }
      this.sendLevel();
    }
    this.density = f.density;
  }

  /** The pulse: call every `SCHEDULE_EVERY_MS`; it schedules plucks up to 100 ms ahead on the audio clock. */
  schedule() {
    const t = this.now();
    const piece = PIECES[this.piece]!;
    const eighthS = 60 / piece.bpm / 2;
    if (this.nextEighth < t) this.nextEighth = t + 0.01;
    const density = this.st === 'playing' ? this.density : this.st === 'rest' ? 1 : 0;
    while (this.nextEighth < t + LOOKAHEAD_S) {
      const on = density === 2 || (density === 1 && this.eighth % 2 === 0);
      if (on) this.pluck(this.nextEighth, piece.chords[this.sec]!.pcs);
      this.eighth++;
      this.nextEighth += eighthS;
    }
  }

  private pluck(at: number, pcs: number[]) {
    const notes = notesIn(pcs, 60, 1);
    const n = notes[this.eighth % notes.length]!;
    const o = this.ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = midiHz(n);
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.6, at + 0.005);
    env.gain.setTargetAtTime(0, at + 0.005, 0.1);
    o.connect(env).connect(this.pulseGain);
    o.start(at);
    o.stop(at + 0.6);
    this.plucks++;
  }

  /**
   * Stop this synth: its oscillators stop and its output is unplugged. The context is the page's
   * (`sound.ts`) and stays open, so a remount (StrictMode, coming back to the room) can build a
   * new synth on it without another click.
   */
  close() {
    for (const v of [this.voices.L, this.voices.R]) for (const o of [...v.oscs, ...v.harm.map((h) => h.osc)]) o.stop();
    for (const b of this.bed) for (const o of [b.a, b.b]) o.stop();
    this.limiter.disconnect();
  }
}
