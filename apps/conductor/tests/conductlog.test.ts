import { describe, expect, it } from 'vitest';
import { RunLog } from '@stacks/body-room';
import { Conductor } from '../game/gestures';
import { validResults } from '../game/protocol';
import { ConductLog, LAG_WARN_MS } from '../web/src/conductlog';

const here = { present: true, missingMs: 0 };

function session() {
  const log = new ConductLog(0, 'full');
  const c = new Conductor();
  log.audioFacts({ sampleRate: 48000, base: 0.01, output: null, state: 'running' }, 0);
  log.events(c.command('begin', 1000), 1000);
  log.events(c.command('section', 2000), 2000);
  log.events(c.command('next', 3000), 3000);
  for (let n = 0, t = 3000; t < 4000; n++, t += 33) log.frame(120 + (n % 5) * 10, 30, here, n % 3 === 0 ? { present: true, missingMs: 66 } : here, t);
  log.particles(1500, 0, 'start');
  log.particles(750, 3500, 'frame time');
  return { log, c };
}

describe('the run log’s Conductor lines', () => {
  it('gesture to sound, the smoothing lag, wrists, frame time, sessions and events; no coordinates', () => {
    const { log } = session();
    const run = new RunLog('full', 0, 'Conductor run log (#198)');
    const text = log.copyText(5000, run, { p50: 6, p95: 11 });
    expect(text).toMatch(/^Conductor run log \(#198\)/);
    expect(text).toMatch(/Sound: 48000 Hz · base 10 ms · output not reported: the figure leaves out the sound device/);
    expect(text).toMatch(/Gesture to sound: p50 1\d\d · p95 1\d\d · max 1\d\d ms/);
    expect(text).toMatch(/Smoothing lag: p50 30 · p95 30 ms/);
    expect(text).toMatch(/Wrists present: left 100% .* right \d+% \(longest gap 66 ms\)/);
    expect(text).toMatch(/Frame time: p50 6 · p95 11 ms · particles 750-1500/);
    expect(text).toMatch(/Session 1: standing · \d+(\.\d)? s · 2 piece\(s\) · 2 section\(s\) · 0 pause\(s\)/);
    expect(text).toMatch(/ready → playing \(desk\)/);
    expect(text).toMatch(/piece Tide/);
    expect(text).toMatch(/Capture to draw/);
    expect(text).not.toMatch(/"x"|joints|leftWrist|\d\.\d{3,}/);
  });

  it('a new run while the music plays carries the session on', () => {
    const { log, c } = session();
    log.close(4000);
    const next = new ConductLog(4000, 'full');
    next.carryOn(4000);
    next.events(c.command('section', 5000), 5000);
    const r = next.results(6000, null);
    expect(r.sessions).toHaveLength(1);
    expect(r.sessions[0]).toMatchObject({ sections: 2 });
  });

  it('notes the lag going over 250 ms and back, once each', () => {
    const log = new ConductLog(0, 'upper');
    expect(log.checkLag('sound', LAG_WARN_MS + 1, 1000)).toBe(true);
    log.checkLag('sound', LAG_WARN_MS + 50, 1100);
    expect(log.checkLag('sound', 200, 2000)).toBe(false);
    const lines = log.eventLines().join('\n');
    expect(lines.match(/sound lag p95 251 ms over 250/g)).toHaveLength(1);
    expect(lines.match(/sound lag back under 250 ms/g)).toHaveLength(1);
  });

  it('results: sessions with gestures and pauses, the sound latency, particle range, valid for the room', () => {
    const { log, c } = session();
    log.events(c.tick(3000), 3000);
    const away = c.phoneGone(4000);
    log.events(away, 4000);
    log.events(c.tick(7100), 7100);
    log.events(c.tick(70_000), 70_000);
    const r = log.results(70_000, null);
    expect(r.sessions).toHaveLength(1);
    expect(r.sessions[0]).toMatchObject({ mode: 'full', pieces: 2, sections: 2, pauses: 1 });
    expect(r.sound).toMatchObject({ base: 0.01, output: null });
    expect(r.particles).toEqual({ min: 750, max: 1500 });
    expect(validResults(r)).toEqual(r);
  });
});
