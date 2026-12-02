import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemo, DemoApp } from '@stacks/demo';
import { fakeBody, fakeGameKit, installFakeNative, NativeError, type BodyFrame, type BodyStats, type FakeHandlers } from '@stacks/native';
import { personas, seed } from '../api/demo-data';
import { manifest } from '../api/manifest';
import { routes } from '../api/routes';
import { App } from '../web/src/App';
import { BodyRunLog, percentile } from '../web/src/body/log';

let cleanupFake: (() => void) | null = null;
const fakeApp = (extra: FakeHandlers = {}) => {
  const body = fakeBody();
  const fake = installFakeNative({
    ...fakeGameKit(),
    ...body.handlers,
    ...extra,
  });
  cleanupFake = () => {
    body.stop();
    fake.remove();
  };
  return { body, fake };
};

beforeEach(() => {
  location.hash = '#/body';
  // jsdom has no canvas: the panel draws nothing, quietly.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  cleanupFake?.();
  cleanupFake = null;
  vi.restoreAllMocks();
});

const renderApp = () => {
  const demo = createDemo({
    manifest,
    routes,
    personas,
    seed,
    storageKey: false,
  });
  render(
    <DemoApp demo={demo}>
      <App />
    </DemoApp>,
  );
};

const start = () => userEvent.click(screen.getByRole('button', { name: 'Start' }));

describe('Body panel', () => {
  it('streams the fake body, counts frames reaching the page, and shows the stats', async () => {
    const { fake } = fakeApp();
    renderApp();
    expect(screen.getByTestId('body-source')).toHaveTextContent('Fake');
    await start();
    expect(fake.log.find((l) => l.name === 'body.start')?.args).toEqual({
      mode: 'upper',
      outline: true,
      outlinePoints: 64,
      hz: 30,
      minConfidence: 0.3,
      camera: 'front',
      preview: 'inset',
    });
    expect(fake.log.some((l) => l.name === 'screen.keepAwake' && (l.args as { on: boolean }).on)).toBe(true);
    await waitFor(() => expect(parseInt(screen.getByTestId('page-rate').textContent!)).toBeGreaterThan(20), { timeout: 3000 });
    await waitFor(() => expect(screen.getByTestId('thermal')).toHaveTextContent('nominal'), { timeout: 2500 });
    expect(screen.getByTestId('outline-on')).toHaveTextContent('on');
    expect(screen.getByTestId('run-log')).toHaveTextContent(/Gyro Gym body run.*mode upper, outline on, preview inset/s);
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(fake.log.some((l) => l.name === 'body.stop')).toBe(true);
    expect(fake.log.at(-1)).toEqual({
      name: 'screen.keepAwake',
      args: { on: false },
    });
  });

  it("says Can't see you when tracking is lost, not for a dropped wrist", async () => {
    const { body } = fakeApp();
    renderApp();
    await start();
    act(() => body.pose('seatedWristDrop'));
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByText("Can't see you")).toBeNull();
    act(() => body.pose('nobody'));
    expect(await screen.findByText("Can't see you", {}, { timeout: 2000 })).toBeInTheDocument();
  });

  it('starts again with a new setting, and shows the degrade as the phone heats', async () => {
    const { body, fake } = fakeApp();
    renderApp();
    await start();
    await userEvent.click(screen.getByRole('button', { name: 'Full body (standing)' }));
    await waitFor(() => expect(fake.log.filter((l) => l.name === 'body.start').at(-1)?.args).toMatchObject({ mode: 'full' }));
    await waitFor(() => expect(screen.getByTestId('run-log')).toHaveTextContent(/mode full.*Thermal: 0:0\d nominal/s), { timeout: 2500 });
    act(() => body.thermal('critical'));
    await waitFor(() => expect(screen.getByTestId('level')).toHaveTextContent('3'), { timeout: 2500 });
    expect(screen.getByTestId('outline-on')).toHaveTextContent('off');
    expect(screen.getByTestId('run-log')).toHaveTextContent(/Thermal: 0:0\d nominal, 0:0\d critical/);
  });

  it('copies the run log as text', async () => {
    fakeApp();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    renderApp();
    await start();
    await waitFor(() => expect(screen.getByTestId('tracked')).not.toHaveTextContent('-'), { timeout: 2500 });
    await userEvent.click(screen.getByRole('button', { name: 'Copy the run log' }));
    expect(writeText).toHaveBeenCalledOnce();
    const text = writeText.mock.calls[0]![0] as string;
    expect(text).toMatch(/^Gyro Gym body run \(stacks#179 Phase 1\)\nApp: unknown; mode upper/);
    expect(text).toMatch(/Latency, capture to page: p50 58\.0 ms/);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('explains each way it can fail', async () => {
    // A browser.
    renderApp();
    expect(screen.getByTestId('body-source')).toHaveTextContent('None');
    await start();
    expect(screen.getByRole('alert')).toHaveTextContent('Body tracking needs the DashyHQ app on an iPhone');
  });

  it('explains an older app, camera access off, Stop on the phone and a busy camera', async () => {
    const older = installFakeNative({ ...fakeGameKit() });
    renderApp();
    await start();
    expect(screen.getByRole('alert')).toHaveTextContent('Update DashyHQ (1.2.0 or newer)');
    older.remove();

    const { body } = fakeApp();
    body.deny();
    await start();
    expect(screen.getByRole('alert')).toHaveTextContent('Turn on Camera for DashyHQ in Settings');
    body.deny(false);
    await start();
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => body.stopByUser());
    expect(await screen.findByRole('alert')).toHaveTextContent('Stopped from the phone');
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
    cleanupFake?.();

    fakeApp({
      'body.start': () => {
        throw new NativeError('failed', 'The camera is in use');
      },
    });
    await start();
    expect(await screen.findByRole('alert')).toHaveTextContent('Body tracking stopped: The camera is in use');
  });
});

describe('BodyRunLog', () => {
  const frame = (ms: number): BodyFrame => ({
    t: 0,
    ms,
    size: { w: 720, h: 1280 },
    people: 1,
    joints: {},
  });
  const stats = (thermal: BodyStats['thermal'], level: number): BodyStats => ({
    state: 'running',
    hz: 30,
    level,
    thermal,
    outline: true,
    captured: 30,
    processed: 30,
    tracked: 20,
    drops: { late: 1, outOfBuffers: 0, discontinuity: 0, other: 0, failed: 2 },
    latency: { p50: 55, p95: 60 },
    vision: { p50: 16.4, p95: 18.2 },
  });

  it('keeps the thermal path, level changes, per-minute rates and latency, as text', () => {
    const log = new BodyRunLog({ mode: 'upper', outline: true, preview: 'inset' }, 0);
    log.stats(stats('nominal', 0), 1000);
    for (let i = 0; i < 90 * 30; i++) log.frame(frame(50 + (i % 20)), i % 3 !== 0, (i * 1000) / 30);
    log.stats(stats('fair', 1), 70_000);
    log.stats(stats('fair', 1), 80_000);
    expect(log.rate(90_000)).toBe(30);
    const text = log.text(90_000, { version: '1.2.0', build: '4201' });
    expect(text.split('\n')).toEqual([
      'Gyro Gym body run (stacks#179 Phase 1)',
      'App: DashyHQ 1.2.0 (4201); mode upper, outline on, preview inset',
      'Elapsed: 1:30; frames to the page: 2700 (30.0/s)',
      'Per minute: 0-1 min 30.0/s (tracked 20.0/s); 1-2 min 30.0/s (tracked 20.0/s)',
      'Latency, capture to page: p50 59.0 ms, p95 68.0 ms (2700 frames)',
      'Thermal: 0:01 nominal, 1:10 fair',
      'Degrade level: 0:01 0, 1:10 1',
      'State: 0:01 running',
      'Drops (app): late 1, out of buffers 0, discontinuity 0, other 0, failed 2',
      'Last second (app): captured 30/s, processed 30/s, tracked 20/s, vision p50 16.4 p95 18.2 ms, hz 30',
    ]);
  });

  it('uses nearest-rank percentiles', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([3, 1, 2], 50)).toBe(2);
    expect(
      percentile(
        [...Array(100).keys()].map((i) => i + 1),
        95,
      ),
    ).toBe(95);
  });
});
