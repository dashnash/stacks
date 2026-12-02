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
import { boxSays, phoneLink } from '../web/src/Screen';
import { GameLog, resultLine, verdictLine } from '../web/src/gamelog';
import { approach, silhouettePoints, START_SCALE } from '../web/src/silhouette';
import { figure, POSES, T_POSE, targetsFor } from '../game/poses';
import type { GameView, Verdict } from '../game/protocol';

const MAX = 'max@demo.stacks';
const T = { timeout: 8000 };
const demos: Demo[] = [];
let fake: { remove(): void } | null = null;
let body: ReturnType<typeof fakeBody>;

beforeEach(() => {
  window.location.hash = '';
  body = fakeBody();
  fake = installFakeNative({ ...body.handlers, ...fakeGameKit() });
  // jsdom has no canvas: nothing is drawn, everything else runs.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => {}) } });
});
afterEach(() => {
  for (const d of demos.splice(0)) d.close();
  body.stop();
  fake?.remove();
  vi.restoreAllMocks();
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

const tPose = (mode: 'upper' | 'full' = 'upper') => figure(targetsFor(POSES[T_POSE]!, mode)!, mode);

async function startPaired() {
  await renderDemo(MAX);
  await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
  const phone = await screen.findByTestId('phone', {}, T);
  await waitFor(() => expect(phone.querySelector('[data-phone="live"]')).not.toBeNull(), T);
  return phone;
}

describe('Shape Shift: landing', () => {
  it('signed out: what it is, the safety note, and sign in', async () => {
    await renderDemo();
    expect(await screen.findByText(manifest.tagline)).toBeInTheDocument();
    expect(screen.getByText(/never a picture/)).toBeInTheDocument();
    expect(screen.getByText(/never needs a jump, a squat or a step toward the screen/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in or request access' })).toBeInTheDocument();
  });

  it('has one demo persona per role', () => {
    expect(personas.map((p) => p.role)).toEqual(manifest.roles.map((r) => r.id));
  });

  it('makes a scannable link to the phone page', () => {
    const link = phoneLink('r1', 'https://shapes.example/');
    expect(link).toBe('https://shapes.example/#/phone/r1');
    expect(encodeQr(link).size).toBeGreaterThan(20);
  });

  it('before a phone joins: the safety note, the QR code and the room code', async () => {
    await renderDemo(MAX);
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
    expect(await screen.findByRole('img', { name: 'QR code to open Shape Shift on your phone' }, T)).toBeInTheDocument();
    expect(screen.getAllByText(/Put the phone on something steady/).length).toBeGreaterThan(0);
  });
});

describe('Shape Shift: hands off', () => {
  it('pairs, asks for a T, calibrates on a held T, counts down and plays', async () => {
    const phone = await startPaired();
    expect(await within(phone).findByRole('heading', { name: 'Hold a T' }, T)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('Hold a T'), T);
    expect(screen.getByText(/Sit back until both hands show, then hold a T/)).toBeInTheDocument();
    act(() => body.set(tPose()));
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('Get ready'), T);
    await waitFor(() => expect(phone.querySelector('[data-game="count"]')).not.toBeNull(), T);
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('Playing'), T);
    // Stepping out of view pauses (after 1.5 s), and the desktop says how to come back.
    act(() => body.set({}));
    expect(await screen.findByText('Paused: come back and hold a T.', {}, T)).toBeInTheDocument();
    expect(await within(phone).findByRole('heading', { name: 'Paused' }, T)).toBeInTheDocument();
    act(() => body.set(tPose()));
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent(/Get ready|Playing/), T);
  }, 30_000);

  it('names the failing check while the T is held', async () => {
    await startPaired();
    const close = tPose();
    for (const [k, [x, y]] of Object.entries(close)) close[k as keyof typeof close] = [0.5 + (x - 0.5) * 2.2, 0.4 + (y - 0.4) * 2.2];
    act(() => body.set(close));
    expect(await screen.findByText(/sit back|Sit back/, { selector: '.lost' }, T)).toBeInTheDocument();
  });

  it('the desktop’s controls: Pause and Resume, End game, then results', async () => {
    await startPaired();
    act(() => body.set(tPose()));
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent(/Get ready|Playing/), T);
    // Arms down: still tracked, and not a T (a held T would resume the game right after Pause).
    act(() => body.set(figure({ lUpper: 15, lFore: 10, rUpper: -15, rFore: -10, shoulders: 0 }, 'upper')));
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('Paused'), T);
    await userEvent.click(screen.getByRole('button', { name: 'End game' }));
    const results = await screen.findByLabelText('Results', {}, T);
    expect(results).toHaveTextContent(/0\s*of 1650/);
    // The results come with the `over` event; the button with the next snapshot, which can come later.
    expect(await screen.findByRole('button', { name: 'New game' }, T)).toBeInTheDocument();
  });

  it('switches what is drawn live and the body mode between games', async () => {
    await startPaired();
    const draw = screen.getByRole('group', { name: 'Draw' });
    await userEvent.keyboard('o');
    expect(within(draw).getByRole('button', { name: 'Outline' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Standing (full body)' }));
    await waitFor(() => expect(body.args?.mode).toBe('full'), T);
    expect(body.args?.preview).toBe('inset');
    expect(body.args?.prompt).toBe('Hold a T to start. Step out of view to pause.');
  });

  it('Stop on the phone: both pages say so, and Start again on the desktop resumes', async () => {
    const phone = await startPaired();
    await userEvent.click(within(phone).getByRole('button', { name: 'Stop' }));
    expect(await screen.findByText('Stopped from the phone.', {}, T)).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('region', { name: 'Your game' })).getByRole('button', { name: 'Start again' }));
    await waitFor(() => expect(phone.querySelector('[data-phone="live"]')).not.toBeNull(), T);
  });

  it('camera access off, a plain browser', async () => {
    body.deny();
    await renderDemo(MAX);
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
    const phone = await screen.findByTestId('phone', {}, T);
    expect(await within(phone).findByText(/Camera access is off/, {}, T)).toBeInTheDocument();
    expect(await screen.findByText(/Camera access is off on the phone/, {}, T)).toBeInTheDocument();
  });

  it('copies a run log with the game’s lines and no coordinates or measurements', async () => {
    await startPaired();
    act(() => body.set(tPose()));
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent(/Get ready|Playing/), T);
    await userEvent.click(screen.getByRole('button', { name: 'Copy the run log' }));
    const text = vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0];
    expect(text).toMatch(/^Shape Shift run log \(#179 Phase 3\)/);
    expect(text).toMatch(/Budget: 250 ms/);
    expect(text).toMatch(/calibrated in \d+\.\d s/);
    expect(text).not.toMatch(/leftWrist|"j"|upperArm|shoulder \d|prop|tilt -?\d/);
  });
});

describe('Shape Shift: pieces', () => {
  const g = (o: Partial<GameView>): GameView => ({ st: 'play', i: 0, n: 12, sc: 0, sk: 0, b: 250, ...o });

  it('says the right thing in the box', () => {
    expect(boxSays(g({ st: 'calib', cal: { p: 0, why: 'feet' } }), 'full', null)).toBe('Your feet are out of the picture: step back.');
    expect(boxSays(g({ st: 'calib', cal: { p: 0, why: 'missing', j: 'leftWrist' } }), 'upper', null)).toBe("Can't see your left wrist.");
    expect(boxSays(g({ st: 'calib', cal: { p: 0, why: 'tilt', fail: true } }), 'upper', null)).toBe("Calibration didn't work: The phone is tilted: prop it straight.");
    expect(boxSays(g({ st: 'paused', pc: 'lost' }), 'upper', null)).toBe('Paused: come back and hold a T.');
    expect(boxSays(g({ st: 'play' }), 'full', 'lost')).toBe("Can't see you. Step back until your feet show.");
    expect(boxSays(g({ st: 'over' }), 'full', null)).toBe('Hold a T for another game.');
    expect(boxSays(g({ st: 'play' }), 'full', null)).toBeNull();
  });

  it('the phone page in large type', () => {
    expect(bigWords({ st: 'calib', sc: 0 })).toBe('Hold a T');
    expect(bigWords({ st: 'count', sc: 0, cd: 2100 })).toBe('3');
    expect(bigWords({ st: 'play', sc: 340 })).toBe('340');
    expect(bigWords({ st: 'paused', sc: 0, pc: 'screen' })).toBe('The screen left');
    expect(bigWords({ st: 'over', sc: 900 })).toBe('900 points');
  });

  it('a silhouette grows from small in the middle to life size on the player’s neck', () => {
    expect(approach(5000, 5000)).toBe(0);
    expect(approach(0, 5000)).toBe(1);
    expect(approach(-100, 5000)).toBe(1);
    const neck = { x: 0.45, y: 0.3 };
    const life = silhouettePoints(T_POSE, 'full', undefined, neck, 1)!;
    expect(life.neck![0]).toBeCloseTo(0.45, 9);
    expect(life.neck![1]).toBeCloseTo(0.3, 9);
    const far = silhouettePoints(T_POSE, 'full', undefined, neck, 0)!;
    const span = (p: typeof far) => p.leftWrist![0] - p.rightWrist![0];
    expect(span(far) / span(life)).toBeCloseTo(START_SCALE, 9);
    // The player's left wrist is on the picture's right (unmirrored); drawing mirrors it.
    expect(life.leftWrist![0]).toBeGreaterThan(life.rightWrist![0]);
    expect(silhouettePoints(POSES.findIndex((p) => p.id === 'star'), 'upper')).toBeNull();
  });

  it('the run log’s game lines', () => {
    const v: Verdict = { i: 2, pose: T_POSE, grade: 'good', points: 80, total: 300, streak: 3, features: null, hold: 520, quality: 0.83, worst: ['lFore', 28.4], after: 400 };
    expect(verdictLine(v)).toBe('#3 T: Good +80 (hold 520 ms q 0.83; worst left forearm 28°; decided 400 ms after arrival)');
    expect(verdictLine({ ...v, grade: 'miss', points: 0, hold: null, quality: null, worst: ['rFore', null] })).toMatch(/Miss \+0 \(no hold; worst right forearm absent/);
    expect(resultLine({ mode: 'full', seconds: 70, score: 840, max: 1650, perfect: 6, good: 3, miss: 3, pauses: 1, calibrations: 2, budget: 250, standard: false, late: [0, 2] })).toMatch(/840\/1650 .* late frames 2/);
    const log = new GameLog(0);
    log.phase({ st: 'calib' }, 0);
    // Counted once per change, not per snapshot.
    for (const why of ['feet', 'feet', 'feet', 'arms', 'arms', 'feet'] as const) log.reason(why);
    log.calibrated(false, 4200);
    log.phase({ st: 'count' }, 4200);
    log.phase({ st: 'paused', pc: 'lost' }, 10_000);
    log.reason('nobody');
    log.calibrated(false, 13_500); // the T that resumes
    log.phase({ st: 'count' }, 13_500);
    log.phase({ st: 'paused', pc: 'desk' }, 20_000);
    log.phase({ st: 'count' }, 21_000); // the desktop's Resume: no T
    expect(log.text(300)).toEqual([
      'Budget: 300 ms',
      '0:00 calibrated in 4.2 s (failing on the way: feet ×2, arms ×1)',
      '0:10 calibrated in 3.5 s (failing on the way: nobody ×1)',
      '0:10 paused (tracking lost) for 3.5 s',
      '0:20 paused (the desktop) for 1.0 s',
    ]);
  });

  it('the run log’s review additions: the give-up, the lag check, late frames by shape; the box on Recalibrate', () => {
    const log = new GameLog(0);
    log.phase({ st: 'calib' }, 0);
    log.phase({ st: 'calib', fail: true }, 60_000);
    log.phase({ st: 'calib', fail: true, why: 'feet' }, 120_000);
    log.lag(true, 320, 250, 130_000);
    log.lag(true, 330, 250, 130_500);
    log.lag(false, 200, 250, 140_000);
    expect(log.text(250)).toEqual([
      'Budget: 250 ms',
      "1:00 calibration didn't work after 60 s (no check failed: nobody was in view)",
      "2:00 calibration didn't work after 60 s (mostly: feet)",
      '2:10 lag p95 320 ms is over the budget of 250 ms',
      '2:20 lag back within the budget of 250 ms',
    ]);
    expect(resultLine({ mode: 'full', seconds: 70, score: 840, max: 1650, perfect: 6, good: 3, miss: 3, pauses: 1, calibrations: 2, budget: 250, standard: false, late: [0, 2, 1] })).toMatch(/late frames 3 \(by shape: 0 2 1\)$/);
    const g = (v: Partial<GameView>): GameView => ({ st: 'lobby', i: 0, n: 12, sc: 0, sk: 0, b: 250, ...v });
    expect(boxSays(g({ st: 'paused', pc: 'desk', rc: true }), 'full', null)).toBe('Recalibrating: hold a T to go on.');
    // Paused for another reason too: that reason comes first.
    expect(boxSays(g({ st: 'paused', pc: 'lost', rc: true }), 'full', null)).toBe(boxSays(g({ st: 'paused', pc: 'lost' }), 'full', null));
  });
});
