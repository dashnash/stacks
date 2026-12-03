import { render, screen, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRef, useState } from 'react';
import { fakeBody, fakeGameKit, installFakeNative } from '@stacks/native';
import { useBodyPhone, type PageEvent } from '../src/react';
import { DEFAULT_OPTS, phoneSays, screenSays, statusOf, type BodyOpts } from '../src/phone';
import { validInput, type PhoneInput } from '../src/wire';

let body: ReturnType<typeof fakeBody>;
let fake: { remove(): void } | null = null;
let sent: PageEvent[];
let inputs: PhoneInput[];
let api: { setSettings: (s: { opts: BodyOpts; run: number }) => void; phone: ReturnType<typeof useBodyPhone> } | null;

function Harness({ prompt, onApi }: { prompt?: string; onApi?: () => void }) {
  const [settings, setSettings] = useState<{ opts: BodyOpts; run: number }>({ opts: DEFAULT_OPTS, run: 0 });
  const pong = useRef<(p: { c: number; s: number }) => void>(() => {});
  const phone = useBodyPhone({
    app: 'Shape Shift',
    live: true,
    settings,
    prompt,
    sendInput: (i) => inputs.push(i),
    sendEvent: (e) => {
      sent.push(e);
      // The server answers pings at once (its clock 1000 ms ahead).
      if ('ping' in e) queueMicrotask(() => pong.current({ c: e.ping, s: e.ping + 1000 }));
      return true;
    },
  });
  pong.current = phone.onPong;
  api = { setSettings, phone };
  onApi?.();
  return <p data-testid="status">{phone.status ?? 'none'}</p>;
}

const statuses = () => sent.flatMap((e) => ('status' in e ? [e.status] : []));

beforeEach(() => {
  sent = [];
  inputs = [];
  api = null;
  body = fakeBody();
  fake = installFakeNative({ ...body.handlers, ...fakeGameKit() });
});
afterEach(() => {
  body.stop();
  fake?.remove();
  fake = null;
});

describe('useBodyPhone', () => {
  it('starts with the room’s settings and the prompt, then sends packed frames on the server’s clock, and stats', async () => {
    render(<Harness prompt="Hold a T to start." />);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('live'));
    expect(body.args).toMatchObject({ mode: 'upper', outline: true, outlinePoints: 64, preview: 'inset', prompt: 'Hold a T to start.' });
    expect(statuses().slice(0, 2)).toEqual(['starting', 'starting']);
    await waitFor(() => expect(inputs.length).toBeGreaterThan(2));
    expect(inputs.every(validInput)).toBe(true);
    // Capture time on the server's clock: about local time + 1000, less the frame's 58 ms.
    const last = inputs.at(-1)!;
    expect(last.tc).toBeGreaterThan(performance.now() + 1000 - 58 - 500);
    expect(last.tc).toBeLessThanOrEqual(performance.now() + 1000);
    await waitFor(() => expect(sent.some((e) => 'stats' in e)).toBe(true), { timeout: 3000 });
    const stats = sent.find((e) => 'stats' in e) as { stats: { page: number; bound: number | null } };
    expect(stats.stats.page).toBeGreaterThan(0);
    expect(stats.stats.bound).not.toBeNull();
  });

  it('numbers frames from 1, never 0: a late frame 0 would count as a new stream and replace newer ones', async () => {
    render(<Harness />);
    await waitFor(() => expect(inputs.length).toBeGreaterThan(1));
    expect(inputs[0]!.s).toBe(1);
    expect(inputs[1]!.s).toBe(2);
    expect(inputs.every((x) => x.s > 0)).toBe(true);
  });

  it('doesn’t restart the camera when only the prompt changes', async () => {
    const { rerender } = render(<Harness prompt="one" />);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('live'));
    const starts = statuses().filter((s) => s === 'starting').length;
    rerender(<Harness prompt="two" />);
    await new Promise((r) => setTimeout(r, 100));
    expect(statuses().filter((s) => s === 'starting').length).toBe(starts);
    expect(body.args?.prompt).toBe('one');
  });

  it('holds Stop pressed before tracking has begun', async () => {
    let stopped = false;
    render(
      <Harness
        onApi={() => {
          if (!stopped && api!.phone.status === 'starting') {
            stopped = true;
            queueMicrotask(() => act(() => api!.phone.stop()));
          }
        }}
      />,
    );
    await waitFor(() => expect(stopped).toBe(true));
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.getByTestId('status')).toHaveTextContent('stopped');
    expect(body.running).toBe(false);
  });

  it('restarts when the desktop changes a setting', async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('live'));
    act(() => api!.setSettings({ opts: { ...DEFAULT_OPTS, mode: 'full' }, run: 0 }));
    await waitFor(() => expect(body.args?.mode).toBe('full'));
  });

  it('explains camera access off, and asks again on Start again', async () => {
    body.deny(true);
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('denied'));
    expect(api!.phone.says).toMatch(/Turn on Camera for DashyHQ/);
    expect(api!.phone.canRestart).toBe(true);
    body.deny(false);
    act(() => api!.phone.startAgain());
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('live'));
  });

  it('reports Stop in the app, and starts again when asked', async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('live'));
    act(() => body.stopByUser());
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('stopped'));
    expect(body.running).toBe(false);
    act(() => api!.phone.startAgain());
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('live'));
    expect(body.running).toBe(true);
  });

  it('stops from the page', async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('live'));
    act(() => api!.phone.stop());
    expect(screen.getByTestId('status')).toHaveTextContent('stopped');
    expect(body.running).toBe(false);
  });

  it('in a plain browser says so and reports unsupported', async () => {
    fake?.remove();
    fake = null;
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('unsupported'));
    expect(api!.phone.says).toBe('Shape Shift needs the DashyHQ app on an iPhone. Open this link in DashyHQ.');
  });
});

describe('the words', () => {
  it('name the app', () => {
    expect(screenSays('Mirror', 'unsupported')).toBe('Your phone opened Mirror in a browser. Open the link in the DashyHQ app instead.');
    expect(phoneSays('Shape Shift', 'forbidden', 'no')).toBe("DashyHQ didn't let Shape Shift track you (“no”).");
    expect(screenSays('Mirror', 'live')).toBeNull();
  });

  it('turn native errors into statuses', () => {
    expect(statusOf({ code: 'unsupported' }, false)).toBe('unsupported');
    expect(statusOf({ code: 'unsupported' }, true)).toBe('old');
    expect(statusOf({ code: 'forbidden', message: 'Camera access is off' }, true)).toBe('denied');
    expect(statusOf({ code: 'forbidden', message: 'not declared' }, true)).toBe('forbidden');
    expect(statusOf({ code: 'cancelled' }, true)).toBe('stopped');
    expect(statusOf({ code: 'failed' }, true)).toBe('failed');
  });
});

vi.setConfig({ testTimeout: 10_000 });
