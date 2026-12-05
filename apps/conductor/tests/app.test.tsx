import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemo, DemoApp, type Demo } from '@stacks/demo';
import { fakeBody, fakeGameKit, installFakeNative } from '@stacks/native';
import { encodeQr, useHashRoute } from '@stacks/web';
import { personas } from '../api/demo-data';
import { manifest } from '../api/manifest';
import { App, demoOptions } from '../web/src/demo/setup';
import { bigWords, Phone } from '../web/src/Phone';
import { centreSays, phoneLink, soundSays } from '../web/src/Screen';
import { forgetSound } from '../web/src/sound';
import { keyAt, pointsFor } from '../web/src/clips';
import { FakeAudioContext } from './fakeAudio';

const MAX = 'max@demo.stacks';
const T = { timeout: 6000 };
const demos: Demo[] = [];
let fake: { remove(): void } | null = null;
let body: ReturnType<typeof fakeBody>;
let contexts: FakeAudioContext[];

beforeEach(() => {
  window.location.hash = '';
  body = fakeBody({ wobble: false });
  fake = installFakeNative({ ...body.handlers, ...fakeGameKit() });
  // jsdom has no canvas and no Web Audio: nothing is drawn, the sound is a recording fake.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  contexts = [];
  vi.stubGlobal(
    'AudioContext',
    class extends FakeAudioContext {
      constructor() {
        super();
        this.state = 'suspended';
        contexts.push(this);
      }
    },
  );
  forgetSound();
});
afterEach(() => {
  for (const d of demos.splice(0)) d.close();
  body.stop();
  fake?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Page() {
  const { segments } = useHashRoute();
  return (
    <>
      <App />
      {segments[0] === 'room' && segments[1] && (
        <div data-testid="phone">
          <Phone roomId={segments[1]} />
        </div>
      )}
    </>
  );
}

async function renderDemo(as?: string) {
  const demo = createDemo({ ...demoOptions(), storageKey: false, gameStartDelayMs: 30 });
  demos.push(demo);
  if (as) await demo.signInAs(as);
  render(
    <DemoApp demo={demo}>
      <Page />
    </DemoApp>,
  );
  return demo;
}

async function startPaired() {
  await renderDemo(MAX);
  await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
  const phone = await screen.findByTestId('phone', {}, T);
  await waitFor(() => expect(phone.querySelector('[data-phone="live"]')).not.toBeNull(), T);
  return phone;
}

const hands = (L: [number, number], R: [number, number]) => pointsFor({ t: 0, L: { x: L[0], h: L[1] }, R: { x: R[0], h: R[1] } }, 'upper');

describe('Conductor: landing', () => {
  it('signed out: what it is, the safety note, and sign in', async () => {
    await renderDemo();
    expect(await screen.findByText(manifest.tagline)).toBeInTheDocument();
    expect(screen.getByText(/never a picture/)).toBeInTheDocument();
    expect(screen.getByText(/Start with the volume low/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in or request access' })).toBeInTheDocument();
  });

  it('has one demo persona per role, and a scannable phone link', () => {
    expect(personas.map((p) => p.role)).toEqual(manifest.roles.map((r) => r.id));
    const link = phoneLink('r1', 'https://conductor.example/');
    expect(link).toBe('https://conductor.example/#/phone/r1');
    expect(encodeQr(link).size).toBeGreaterThan(20);
  });
});

describe('Conductor: the desktop', () => {
  it('Start makes the sound from the click; the QR code and safety note show until the phone joins', async () => {
    await renderDemo(MAX);
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.resumed).toBe(1);
    expect(await screen.findByRole('img', { name: 'QR code to open Conductor on your phone' }, T)).toBeInTheDocument();
    expect(screen.getAllByText(/Put the phone on something steady/).length).toBeGreaterThan(0);
  });

  it('pairs, then both hands up begins the music; the phone shows it; arms down rests', async () => {
    const phone = await startPaired();
    // The sound: the fake context was suspended (no gesture yet); "Turn on sound" resumes it.
    contexts[0]!.state = 'suspended';
    expect(await screen.findByRole('button', { name: /click to turn it back on/ }, T)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /click to turn it back on/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /turn it back on/ })).toBeNull(), T);
    expect(await screen.findByText(/Raise both hands above your head/, {}, T)).toBeInTheDocument();
    act(() => body.set(hands([-0.4, 1.4], [0.4, 1.4])));
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('Playing'), T);
    await waitFor(() => expect(within(phone).getByRole('heading')).toHaveTextContent('Dawn · 1/4'), T);
    expect(screen.getByTestId('audio')).toHaveTextContent('48000 Hz · running');
    act(() => body.set(hands([-0.7, -1.7], [0.7, -1.7])));
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('Resting'), T);
  }, 15_000);

  it('the controls: next section, next piece, rest and begin; the run log copies numbers only', async () => {
    const clip = vi.fn(async (_: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clip } });
    await startPaired();
    act(() => body.set(hands([-0.9, 0], [0.9, 0])));
    await userEvent.click(screen.getByRole('button', { name: 'Begin' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next section' }));
    expect(screen.getByText(/section 2 of 4/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Next piece' }));
    expect(screen.getByText('Tide')).toBeInTheDocument();
    expect(screen.getByTestId('state')).toHaveTextContent('Resting');
    await userEvent.click(screen.getByRole('button', { name: 'Begin' }));
    expect(screen.getByTestId('state')).toHaveTextContent('Playing');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy the run log' })).toBeEnabled(), T);
    await userEvent.click(screen.getByRole('button', { name: 'Copy the run log' }));
    await waitFor(() => expect(clip).toHaveBeenCalled(), T);
    const text = clip.mock.calls[0]![0];
    expect(text).toMatch(/Conductor run log \(#198\)/);
    expect(text).toMatch(/Gesture to sound/);
    expect(text).toMatch(/piece Tide/);
    expect(text).not.toMatch(/leftWrist|joints|"x"/);
  }, 15_000);
});

describe('Conductor: words', () => {
  it('the screen’s words: lost, paused, framing, ready, rest', () => {
    const base = { st: 'playing' as const, mode: 'upper' as const, lostMs: null, welcome: false, topOut: false, people: 1 };
    expect(centreSays(base)).toBeNull();
    expect(centreSays({ ...base, lostMs: 500 })).toBeNull();
    expect(centreSays({ ...base, lostMs: 1200 })).toMatch(/^Can't see you/);
    expect(centreSays({ ...base, st: 'paused', lostMs: 5000 })).toMatch(/^The music is waiting/);
    expect(centreSays({ ...base, st: 'ready', topOut: true })).toMatch(/sit back/);
    expect(centreSays({ ...base, st: 'ready', topOut: true, mode: 'full' })).toMatch(/step back/);
    expect(centreSays({ ...base, st: 'rest', welcome: true })).toMatch(/^Welcome back/);
    expect(centreSays({ ...base, st: 'rest' })).toMatch(/right hand alone for the next piece/);
    for (const st of ['ready', 'playing', 'rest', 'paused'] as const) expect(centreSays({ ...base, st, lostMs: 9999 }) ?? '').not.toMatch(/error/i);
  });

  it('the sound’s words', () => {
    expect(soundSays(false, null)).toMatch(/can't play the sound/);
    expect(soundSays(true, null)).toMatch(/click to turn it on/);
    expect(soundSays(true, 'suspended')).toMatch(/paused the sound/);
    expect(soundSays(true, 'interrupted')).toMatch(/paused the sound/);
    expect(soundSays(true, 'running')).toBeNull();
  });

  it('the phone’s big words', () => {
    expect(bigWords({ st: 'ready', piece: 0, sec: 0 })).toBe('Raise both hands');
    expect(bigWords({ st: 'playing', piece: 2, sec: 3 })).toBe('Embers · 4/4');
    expect(bigWords({ st: 'rest', piece: 1, sec: 0 })).toBe('Rest · Tide');
    expect(bigWords({ st: 'paused', piece: 1, sec: 0 })).toBe('Paused');
  });

  it('the clips are synthetic and keep the hands in the picture', () => {
    for (let s = 0; s < 44; s += 0.25)
      for (const mode of ['upper', 'full'] as const) {
        const pts = pointsFor(keyAt(s), mode);
        for (const [x, y] of Object.values(pts)) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(1);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(1);
        }
      }
  });
});
