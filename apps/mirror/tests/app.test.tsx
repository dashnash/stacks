import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemo, DemoApp, type Demo } from '@stacks/demo';
import { fakeBody, fakeGameKit, installFakeNative } from '@stacks/native';
import { useHashRoute } from '@stacks/web';
import { personas } from '../api/demo-data';
import { manifest } from '../api/manifest';
import { App, demoOptions } from '../web/src/demo/setup';
import { Phone } from '../web/src/Phone';
import { phoneLink } from '../web/src/Screen';
import { encodeQr } from '../web/src/qr';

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

/** The demo page: the app, and while a room is open, the pretend phone (the same persona's second seat). */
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

/** Start, then wait until the pretend phone tracks and the desktop draws. */
async function startPaired() {
  await renderDemo(MAX);
  await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
  const phone = await screen.findByTestId('phone', {}, T);
  await waitFor(() => expect(phone.querySelector('[data-phone="live"]')).not.toBeNull(), T);
  return phone;
}

describe('Mirror: landing', () => {
  it('signed out: what it is, and sign in or request access', async () => {
    await renderDemo();
    expect(await screen.findByText(manifest.tagline)).toBeInTheDocument();
    expect(screen.getByText(/never a picture/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in or request access' })).toBeInTheDocument();
  });

  it('has one demo persona per role', () => {
    expect(personas.map((p) => p.role)).toEqual(manifest.roles.map((r) => r.id));
  });

  it('makes a scannable link to the phone page', () => {
    const link = phoneLink('r1', 'https://mirror.example/');
    expect(link).toBe('https://mirror.example/#/phone/r1');
    expect(encodeQr(link).size).toBeGreaterThan(20);
  });
});

describe('Mirror: pairing and drawing', () => {
  it('pairs the phone, draws it live and measures capture to draw', async () => {
    const phone = await startPaired();
    expect(within(phone).getByText('Tracking')).toBeInTheDocument();
    // The phone ran with the room's settings: upper body, outline, inset, 64 points.
    expect(body.args).toMatchObject({ mode: 'upper', outline: true, preview: 'inset', outlinePoints: 64 });
    await waitFor(() => expect(screen.getByTestId('desktop-rate').textContent).toMatch(/^[1-9]\d*\/s$/), T);
    await waitFor(() => expect(screen.getByTestId('latency').textContent).toMatch(/p50 -?\d+ · p95 -?\d+ ms/), T);
    expect(screen.getByText(/Capture to draw \(demo\)/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('thermal')).toHaveTextContent('nominal · level 0'), T);
    // No QR once paired.
    expect(screen.queryByRole('img', { name: /QR code/ })).toBeNull();
  });

  it('fades and says so when it can’t see you, rather than guessing', async () => {
    await startPaired();
    act(() => body.pose('nobody'));
    expect(await screen.findByText(/Can't see you\. Sit back until both hands show/, {}, T)).toBeInTheDocument();
    act(() => body.pose('tPose'));
    await waitFor(() => expect(screen.queryByText(/Can't see you/)).toBeNull(), T);
  });

  it('switches what is drawn live, and the phone’s settings with a restart', async () => {
    await startPaired();
    const draw = screen.getByRole('group', { name: 'Draw' });
    await userEvent.click(within(draw).getByRole('button', { name: 'Skeleton' }));
    expect(within(draw).getByRole('button', { name: 'Skeleton' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.keyboard('o');
    expect(within(draw).getByRole('button', { name: 'Outline' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Full body' }));
    await waitFor(() => expect(body.args?.mode).toBe('full'), T);
    // The phone keeps the inset preview: no switch to full screen until stacks#189 is fixed.
    expect(body.args?.preview).toBe('inset');
    expect(screen.queryByRole('button', { name: /Phone preview/ })).toBeNull();
  });

  it('shows the phone getting hot and the degrade level', async () => {
    await startPaired();
    act(() => body.thermal('serious'));
    await waitFor(() => expect(screen.getByTestId('thermal')).toHaveTextContent('serious · level 2'), T);
    expect(screen.getByText('off (phone hot)')).toBeInTheDocument();
  });

  it('copies a run log with numbers only', async () => {
    await startPaired();
    await waitFor(() => expect(screen.getByTestId('latency').textContent).toMatch(/p50 -?\d+/), T);
    await waitFor(() => expect(screen.getByTestId('thermal')).toHaveTextContent('nominal'), T);
    await userEvent.click(screen.getByRole('button', { name: 'Copy the run log' }));
    const text = vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0];
    expect(text).toMatch(/^Mirror run log/);
    expect(text).toMatch(/Capture to draw \(ms; ± bound/);
    expect(text).toMatch(/Thermal: 0:0\d nominal/);
    expect(text).toMatch(/Frames\/s: desktop \d/);
    expect(text).not.toMatch(/leftWrist|"j"|outline":/);
  });
});

describe('Mirror: explained, not broken', () => {
  it('Stop on the phone: both screens say so, and Start again on the desktop resumes', async () => {
    const phone = await startPaired();
    await userEvent.click(within(phone).getByRole('button', { name: 'Stop' }));
    expect(await screen.findByText('Stopped from the phone.', {}, T)).toBeInTheDocument();
    expect(within(phone).getByRole('alert')).toHaveTextContent('Stopped. Start again');
    const desktop = screen.getByRole('region', { name: 'Your wireframe' });
    await userEvent.click(within(desktop).getByRole('button', { name: 'Start again' }));
    await waitFor(() => expect(phone.querySelector('[data-phone="live"]')).not.toBeNull(), T);
  });

  it('Stop in the app’s camera view is explained too', async () => {
    const phone = await startPaired();
    act(() => body.stopByUser());
    expect(await screen.findByText('Stopped from the phone.', {}, T)).toBeInTheDocument();
    await userEvent.click(within(phone).getByRole('button', { name: 'Start again' }));
    await waitFor(() => expect(phone.querySelector('[data-phone="live"]')).not.toBeNull(), T);
  });

  it('camera access off', async () => {
    body.deny();
    await renderDemo(MAX);
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
    const phone = await screen.findByTestId('phone', {}, T);
    expect(await within(phone).findByText(/Camera access is off\. Turn on Camera for DashyHQ in Settings/, {}, T)).toBeInTheDocument();
    expect(await screen.findByText(/Camera access is off on the phone/, {}, T)).toBeInTheDocument();
    body.deny(false);
    await userEvent.click(within(phone).getByRole('button', { name: 'Start again' }));
    await waitFor(() => expect(phone.querySelector('[data-phone="live"]')).not.toBeNull(), T);
  });

  it('a plain browser in the phone seat', async () => {
    fake?.remove();
    fake = null;
    await renderDemo(MAX);
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
    const phone = await screen.findByTestId('phone', {}, T);
    expect(await within(phone).findByText(/needs the DashyHQ app on an iPhone/, {}, T)).toBeInTheDocument();
    expect(within(phone).getByRole('button', { name: 'Copy the link' })).toBeInTheDocument();
    expect(await screen.findByText(/Your phone opened Mirror in a browser/, {}, T)).toBeInTheDocument();
    // The QR stays up so the right app can scan it.
    expect(screen.getByRole('img', { name: /QR code/ })).toBeInTheDocument();
  });

  it('an older DashyHQ (no body tracking)', async () => {
    fake?.remove();
    fake = installFakeNative({ ...fakeGameKit() });
    await renderDemo(MAX);
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
    const phone = await screen.findByTestId('phone', {}, T);
    expect(await within(phone).findByText(/Update DashyHQ \(1\.2\.0 or newer\)/, {}, T)).toBeInTheDocument();
    expect(await screen.findByText(/Your phone's DashyHQ is too old/, {}, T)).toBeInTheDocument();
  });

  it('before a phone joins: the QR code and the room code', async () => {
    await renderDemo(MAX);
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
    // No pretend phone: render just the app.
    expect(await screen.findByRole('img', { name: 'QR code to open Mirror on your phone' }, T)).toBeInTheDocument();
  });
});

describe('Mirror: running rooms (owners)', () => {
  const OLIVE = 'olive@demo.stacks';
  const go = (hash: string) => act(() => void (window.location.hash = hash));

  /** Start a room from Home (the desktop joins it), then come back home. */
  async function startRoom() {
    go('#/');
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/room\//), T);
    await screen.findByRole('region', { name: 'Your wireframe' }, T);
  }

  it('lists the running rooms with who started them and who is connected, and closes one', async () => {
    const demo = await renderDemo(OLIVE);
    await startRoom();
    // A phone joins too. The desktop's seat stays listed after it navigates away (a seat is kept 20 s after its device drops).
    const id = decodeURIComponent(window.location.hash.split('/')[2]!);
    await waitFor(async () => expect((await demo.client.get<{ room: { status: string } }>(`/rooms/${encodeURIComponent(id)}`)).room.status).toBe('open'), T);
    await demo.client.post(`/rooms/${encodeURIComponent(id)}/join`, { device: 'phone' });
    go('#/');
    await userEvent.click(await screen.findByRole('link', { name: 'Running rooms' }, T));
    const list = await screen.findByRole('region', { name: 'Running rooms' }, T);
    const row = await within(list).findByRole('listitem', {}, T);
    expect(row).toHaveTextContent(/started by Olive/);
    await waitFor(() => expect(row).toHaveTextContent('Olive (phone)'), T);
    expect(row).toHaveTextContent('Olive (desktop)');
    await userEvent.click(within(row).getByRole('button', { name: 'Close' }));
    await userEvent.click(within(row).getByRole('button', { name: /^Close .* now$/ }));
    expect(await within(list).findByText('No rooms running.', {}, T)).toBeInTheDocument();
  });

  it('is only for people who manage access', async () => {
    await renderDemo(MAX);
    go('#/rooms');
    expect(await screen.findByRole('alert', {}, T)).toHaveTextContent('Only people who manage access');
    go('#/');
    expect(await screen.findByRole('button', { name: 'Start' }, T)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Running rooms' })).toBeNull();
  });

  it('points owners at it when every room is taken', async () => {
    await renderDemo(OLIVE);
    for (let i = 0; i < (manifest.gameServer?.maxRooms ?? 4); i++) await startRoom();
    go('#/');
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }, T));
    expect(await screen.findByText(/Too many games running/, {}, T)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See the running rooms and close one' })).toHaveAttribute('href', '#/rooms');
  });
});
