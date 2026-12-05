import { describe, expect, it } from 'vitest';
import type { BodyMode } from '@stacks/native';
import { Conductor, type ConductEvent } from '../game/gestures';
import { SignalTracker } from '../game/signals';
import { keyAt, pointsFor, SCRIPT_S } from '../web/src/clips';
import { frameOf } from './helpers';

/** Play the demo's script at 30 frames/s through the real signals and gestures. */
function play(mode: BodyMode, seconds = SCRIPT_S) {
  const tracker = new SignalTracker(mode);
  const c = new Conductor();
  const events: (ConductEvent & { s: number })[] = [];
  for (let n = 0; n * 33.3 < seconds * 1000; n++) {
    const ms = n * 33.3;
    const pts = pointsFor(keyAt(ms / 1000), mode, n);
    const sig = tracker.update(frameOf(pts), ms);
    for (const e of [...c.frame(sig, ms), ...c.tick(ms)]) events.push({ ...e, s: Math.round(ms / 100) / 10 });
  }
  return { c, events };
}

const gestures = (es: ConductEvent[]) => es.flatMap((e) => (e.kind === 'gesture' ? [e.g] : []));
const states = (es: ConductEvent[]) => es.flatMap((e) => (e.kind === 'state' ? [`${e.to}:${e.cause}`] : []));

describe('the demo script, through the real signals and gestures', () => {
  for (const mode of ['full', 'upper'] as const) {
    it(`plays every gesture in order (${mode === 'full' ? 'standing' : 'seated'})`, () => {
      const { events } = play(mode);
      expect(gestures(events)).toEqual(['begin', 'crescendo', 'sweep', 'sweep', 'sustain', 'rest', 'next', 'begin', 'begin']);
      expect(states(events)).toEqual(['playing:gesture', 'rest:gesture', 'playing:gesture', 'paused:lost', 'rest:back', 'playing:gesture']);
      expect(events.filter((e) => e.kind === 'section')).toHaveLength(2);
      expect(events.filter((e) => e.kind === 'piece')).toHaveLength(1);
    });
  }
});
