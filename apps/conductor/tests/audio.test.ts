import { describe, expect, it } from 'vitest';
import { dbGain } from '../game/music';
import { GAIN_TAU_S, Synth, type HandParams, type MusicFrame } from '../web/src/audio';
import { FakeAudioContext, type FakeNode } from './fakeAudio';

const hand = (p: Partial<HandParams> = {}): HandParams => ({ on: true, back: false, note: 60, harmony: [], gainDb: -12, cutoff: 1000, pan: 0, ...p });
const frame = (L: Partial<HandParams> = {}, R: Partial<HandParams> = {}, more: Partial<MusicFrame> = {}): MusicFrame => ({ L: hand(L), R: hand({ note: 72, ...R }), bedCutoff: 800, swayN: 0, density: 1, ...more });

function synth() {
  const ctx = new FakeAudioContext();
  const s = new Synth(ctx as unknown as AudioContext);
  return { ctx, s };
}

/** The two hand voices' gain nodes (the gains right before a pan). */
const voiceGains = (ctx: FakeAudioContext) => ctx.of('gain').filter((g) => g.out.some((n) => n.kind === 'pan'));

describe('the graph', () => {
  it('ends in a limiter: master → swell → compressor (−6 dB, 12:1) → the speakers', () => {
    const { ctx, s } = synth();
    const [comp] = ctx.of('compressor');
    expect(comp!.out).toEqual([ctx.destination]);
    expect((s.swell as unknown as FakeNode).out).toEqual([comp]);
    expect((s.master as unknown as FakeNode).out).toEqual([s.swell]);
    expect([comp!.threshold.value, comp!.ratio.value, comp!.knee.value]).toEqual([-6, 12, 0]);
    expect(ctx.of('convolver')).toHaveLength(1);
  });

  it('closing stops its oscillators and unplugs it, but leaves the page’s context open for the next synth', () => {
    const { ctx, s } = synth();
    s.close();
    expect(ctx.of('osc').filter((o) => o.stopped === null)).toEqual([]);
    expect(ctx.of('compressor')[0]!.out).toEqual([]);
    expect(ctx.state).not.toBe('closed');
  });

  it('is silent until a piece begins', () => {
    const { ctx, s } = synth();
    s.apply(frame());
    for (const g of voiceGains(ctx)) expect(g.gain.value).toBe(0);
  });
});

describe('the hands', () => {
  it('playing, a frame sets each voice’s loudness with the 20 ms ramp, its pitch, brightness and pan', () => {
    const { ctx, s } = synth();
    s.setState('playing');
    s.apply(frame({ gainDb: -12, cutoff: 900, pan: -0.5 }, { gainDb: -6 }));
    const [L, R] = voiceGains(ctx);
    expect(L!.gain.last).toEqual(['target', dbGain(-12), 0, GAIN_TAU_S]);
    expect(R!.gain.last?.[1]).toBeCloseTo(dbGain(-6));
    const filters = ctx.of('filter');
    expect(filters[0]!.frequency.last?.[1]).toBe(900);
    expect(ctx.of('pan')[0]!.pan.last?.[1]).toBe(-0.5);
    const tri = ctx.of('osc')[0]!;
    expect(tri.frequency.last?.[1]).toBeCloseTo(261.63, 1);
  });

  it('a hand that goes missing fades (400 ms); back, it fades in faster with no glide', () => {
    const { ctx, s } = synth();
    s.setState('playing');
    s.apply(frame());
    s.apply(frame({ on: false }));
    const [L] = voiceGains(ctx);
    expect(L!.gain.last).toEqual(['target', 0, 0, 0.4]);
    s.apply(frame({ back: true, note: 64 }));
    expect(L!.gain.last?.[3]).toBe(0.1);
    expect(ctx.of('osc')[0]!.frequency.last?.[0]).toBe('set');
  });

  it('the right hand’s harmony voices fade in with the spread', () => {
    const { ctx, s } = synth();
    s.setState('playing');
    s.apply(frame({}, { harmony: [76] }));
    const harm = ctx.of('gain').filter((g) => g.gain.calls.length && g.out.some((n) => n.kind === 'filter') && ctx.of('osc').some((o) => o.out.includes(g)));
    const values = harm.map((g) => g.gain.last?.[1]);
    expect(values.filter((v) => v === 0.5)).toHaveLength(1);
    expect(values.filter((v) => v === 0)).toHaveLength(1);
  });

  it('sustain holds the notes and fades 12 dB slowly; new frames don’t move them', () => {
    const { ctx, s } = synth();
    s.setState('playing');
    s.apply(frame({ gainDb: -12 }));
    s.setSustain(true);
    const [L] = voiceGains(ctx);
    expect(L!.gain.last?.[1]).toBeCloseTo(dbGain(-24));
    expect(L!.gain.last?.[3]).toBe(2.5);
    const tri = ctx.of('osc')[0]!;
    const before = tri.frequency.calls.length;
    s.apply(frame({ note: 67, gainDb: -6 }));
    expect(tri.frequency.calls.length).toBe(before);
    s.setSustain(false);
    s.apply(frame({ note: 67, gainDb: -6 }));
    expect(tri.frequency.calls.length).toBeGreaterThan(before);
  });
});

describe('the states and the swell', () => {
  it('the bed: playing −18 dB, rest 12 dB under, paused a −30 dB drone (never cut), ready off', () => {
    const { ctx, s } = synth();
    const bed = ctx.of('gain').find((g) => g.out.length === 2 && ctx.of('filter').some((f) => f.out.includes(g) && ctx.of('pan').some((p) => p.out.includes(f))))!;
    s.setState('playing');
    expect(bed.gain.last?.[1]).toBeCloseTo(dbGain(-18));
    s.setState('rest');
    expect(bed.gain.last?.[1]).toBeCloseTo(dbGain(-30));
    s.setState('paused');
    expect(bed.gain.last?.[1]).toBeCloseTo(dbGain(-30));
    expect(bed.gain.last?.[3]).toBe(2);
    s.setState('ready');
    expect(bed.gain.last?.[1]).toBe(0);
  });

  it('the crescendo is at most +6 dB, ramped (time constant 0.7 s)', () => {
    const { s } = synth();
    s.setCrescendo(true);
    expect((s.swell as unknown as { gain: { last: unknown[] } }).gain.last).toEqual(['target', dbGain(6), 0, 0.7]);
    s.setCrescendo(false);
    expect((s.swell as unknown as { gain: { last: unknown[] } }).gain.last?.[1]).toBe(1);
  });

  it('volume and mute', () => {
    const { s } = synth();
    const g = (s.master as unknown as { gain: { last: unknown[] } }).gain;
    s.setVolume(0.4);
    expect(g.last?.[1]).toBe(0.4);
    s.setMuted(true);
    expect(g.last?.[1]).toBe(0);
    s.setMuted(false);
    expect(g.last?.[1]).toBe(0.4);
  });
});

describe('the pulse', () => {
  it('schedules plucks 100 ms ahead on an eighth-note grid, by density', () => {
    const { ctx, s } = synth();
    s.setState('playing');
    s.apply(frame({}, {}, { density: 2 }));
    for (let t = 0; t <= 2; t += 0.025) {
      ctx.currentTime = t;
      s.schedule();
    }
    // Dawn at 72 bpm: an eighth is 0.417 s; two plucks per beat over ~2.1 s is about 5.
    expect(s.plucks).toBeGreaterThanOrEqual(4);
    expect(s.plucks).toBeLessThanOrEqual(6);
    const starts = ctx.of('osc').filter((o) => o.stopped !== null).map((o) => o.started!);
    for (const t of starts) expect(t).toBeLessThanOrEqual(2 + 0.1 + 1e-9);
  });

  it('density 0 plays nothing; rest plays one per beat quietly; paused none', () => {
    const run = (st: 'playing' | 'rest' | 'paused', density: number) => {
      const { ctx, s } = synth();
      s.setState(st);
      s.apply(frame({}, {}, { density }));
      for (let t = 0; t <= 2.5; t += 0.025) {
        ctx.currentTime = t;
        s.schedule();
      }
      return s.plucks;
    };
    expect(run('playing', 0)).toBe(0);
    expect(run('rest', 0)).toBeGreaterThanOrEqual(2);
    expect(run('paused', 2)).toBe(0);
  });
});

describe('latency facts', () => {
  it('sound out = the ramp + base + output latency, and says when output isn’t reported', () => {
    const { ctx, s } = synth();
    expect(s.outMs()).toBeCloseTo((GAIN_TAU_S + 0.01 + 0.03) * 1000);
    ctx.outputLatency = undefined;
    expect(s.facts().output).toBeNull();
    expect(s.outMs()).toBeCloseTo((GAIN_TAU_S + 0.01) * 1000);
  });
});
