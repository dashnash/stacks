import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BLE_DOWN_CHARACTERISTIC,
  BLE_INFO_CHARACTERISTIC,
  BLE_UP_CHARACTERISTIC,
  encodeFrames,
  fakeBle,
  fakeBluetooth,
  FrameReader,
  getNative,
  installFakeNative,
  memoryRadio,
  NativeError,
  readInfo,
  STACKS_GAME_SERVICE,
  type BleChannel,
  type BleServeEvent,
} from '../src/index';

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] }));
afterEach(() => vi.useRealTimers());
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** A phone page with the pretend app, and a desktop with the pretend navigator.bluetooth, on one radio. */
function rig(opts: Parameters<typeof fakeBle>[0] extends infer O ? Partial<O> : never = {}) {
  const radio = memoryRadio();
  const app = fakeBle({ radio, ...opts });
  const page: Record<string, unknown> = {};
  installFakeNative(app.handlers, page as never, { version: '1.3.0' });
  const native = getNative(page as never);
  const desktop = fakeBluetooth({ radio });
  const events: BleServeEvent[] = [];
  return { radio, app, native, desktop, events };
}

/** The desktop side: connect, read info, subscribe; collect what the phone sends. */
async function connectDesktop(desktop: ReturnType<typeof fakeBluetooth>, namePrefix = 'DQK7RM') {
  const device = await desktop.requestDevice({ filters: [{ services: [STACKS_GAME_SERVICE], namePrefix }] });
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(STACKS_GAME_SERVICE);
  const infoChar = await service.getCharacteristic(BLE_INFO_CHARACTERISTIC);
  const readNow = async () => readInfo(new Uint8Array((await infoChar.readValue()).buffer));
  // As on iOS: 0 until this desktop subscribes, then the phone's notify size.
  const before = await readNow();
  const up = await service.getCharacteristic(BLE_UP_CHARACTERISTIC);
  const down = await service.getCharacteristic(BLE_DOWN_CHARACTERISTIC);
  const got: [BleChannel, string][] = [];
  const reader = new FrameReader({ onMessage: (ch, t) => got.push([ch, t]), onBroken: () => got.push(['control', 'BROKEN']) });
  up.addEventListener('characteristicvaluechanged', (ev) => {
    const v = (ev.target as { value: DataView }).value;
    reader.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  });
  await up.startNotifications();
  const info = await readNow();
  expect(before).toEqual({ ...info, mtu: 0 });
  const seq: Record<string, number> = { control: 0, state: 0, event: 0 };
  // Writes go out one at a time, at the link's pace (advance the clock to let them).
  let chain = Promise.resolve();
  const send = (ch: BleChannel, text: string) => {
    const frames = encodeFrames(ch, seq[ch]!++, text, info!.mtu);
    chain = chain.then(async () => {
      for (const f of frames) await down.writeValueWithoutResponse(f);
    });
  };
  return { device, server, info: info!, got, send };
}

describe('native.ble', () => {
  it('is there only in an app that has it; elsewhere it says unsupported, never throws', async () => {
    const browser = getNative({} as never);
    expect(browser.ble.available).toBe(false);
    expect(await browser.ble.status()).toEqual({ state: 'unavailable', authorization: 'denied' });
    expect(await browser.ble.requestPermission()).toBe('unsupported');
    const s = browser.ble.serve({ name: 'DQK7RM', onEvent: () => {} });
    await expect(s.ready).rejects.toMatchObject({ code: 'unsupported' });
    s.send('state', '{}');
    s.stop();
  });

  it('an app that lists the calls but is older than 1.3.0 (built between the SDK and the shell) is unavailable', async () => {
    const radio = memoryRadio();
    const app = fakeBle({ radio });
    const page: Record<string, unknown> = {};
    installFakeNative(app.handlers, page as never, { version: '1.2.0' });
    const native = getNative(page as never);
    expect(native.ble.available).toBe(false);
    expect(await native.ble.status()).toEqual({ state: 'unavailable', authorization: 'denied' });
    expect(await native.ble.requestPermission()).toBe('unsupported');
  });

  it('a call the app lists but has no handler for answers as unsupported, not an error', async () => {
    const page: Record<string, unknown> = {};
    // The shell's router answers a listed call it has no handler for with `unsupported`.
    const none = () => {
      throw new NativeError('unsupported', 'not something this app does');
    };
    installFakeNative({ 'ble.serve': none, 'ble.status': none, 'ble.requestPermission': none } as never, page as never, { version: '1.3.0' });
    const native = getNative(page as never);
    expect(native.ble.available).toBe(true);
    expect(await native.ble.status()).toEqual({ state: 'unavailable', authorization: 'denied' });
    expect(await native.ble.requestPermission()).toBe('unsupported');
  });

  it('a desktop that connects before the app answers ble.serve is heard, and the page can answer it at once', async () => {
    const sent: unknown[] = [];
    const events: BleServeEvent[] = [];
    const page: Record<string, unknown> = {};
    const fake = installFakeNative(
      {
        'ble.serve': async (args: { channel: string }, ctx: { emit(channel: string, payload: unknown): void }) => {
          // The link comes up before the answer goes back (a bridge message, so a later task).
          await new Promise((r) => setTimeout(r, 0));
          ctx.emit(args.channel, { events: [{ type: 'connected', mtu: 182 }] });
          await new Promise((r) => setTimeout(r, 50));
          return { channel: args.channel, state: 'poweredOn' };
        },
        'ble.send': (args: unknown) => (sent.push(args), { queued: true }),
        'ble.stop': () => ({}),
      } as never,
      page as never,
      { version: '1.3.0' },
    );
    const native = getNative(page as never);
    const server = native.ble.serve({
      name: 'DQK7RM',
      onEvent: (e) => {
        events.push(e);
        if (e.type === 'connected') server.send('control', '{"hello":{"ticket":"t"}}');
      },
    });
    await wait(100);
    await server.ready;
    expect(events[0]).toEqual({ type: 'connected', mtu: 182 });
    expect(sent).toEqual([{ channel: expect.stringMatching(/^ble-/), ch: 'control', data: '{"hello":{"ticket":"t"}}' }]);
    expect(fake.log.map((l) => l.name)).toContain('ble.send');
  });

  it('does not serve without Bluetooth permission: forbidden, as the app answers', async () => {
    const { native } = rig({ authorization: 'denied' });
    await expect(native.ble.serve({ name: 'DQK7RM', onEvent: () => {} }).ready).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('refuses a name that is not DQ and a room code', async () => {
    const { native } = rig();
    await expect(native.ble.serve({ name: 'Ann’s phone', onEvent: () => {} }).ready).rejects.toBeInstanceOf(NativeError);
  });

  it('reports the radio and permission, and asks once', async () => {
    const { native, app } = rig({ authorization: 'notDetermined' });
    expect(await native.ble.status()).toEqual({ state: 'unauthorized', authorization: 'notDetermined' });
    expect(await native.ble.requestPermission()).toBe('granted');
    expect(await native.ble.status()).toEqual({ state: 'poweredOn', authorization: 'allowed' });
    app.deny();
    expect(await native.ble.requestPermission()).toBe('denied');
  });

  it('serves the link end to end: the desktop finds DQ<code>, reads info, and whole messages cross both ways', async () => {
    const { native, desktop, events } = rig();
    const server = native.ble.serve({ name: 'DQK7RM', onEvent: (e) => events.push(e) });
    await server.ready;
    await wait(500);
    const d = await connectDesktop(desktop);
    expect(d.info).toEqual({ v: 1, app: '1.3.0', mtu: 182, code: 'K7RM' });
    await wait(20);
    expect(events).toContainEqual({ type: 'connected', mtu: 182 });

    server.send('control', JSON.stringify({ hello: { ticket: 't' } }));
    server.send('state', JSON.stringify({ i: 1 }));
    server.send('state', JSON.stringify({ i: 2 }));
    server.send('event', JSON.stringify({ event: 'x'.repeat(500) }));
    await wait(200);
    expect(d.got.map(([ch]) => ch)).toEqual(['control', 'event', 'state']);
    expect(d.got[2]).toEqual(['state', '{"i":2}']);

    d.send('event', JSON.stringify({ welcome: {} }));
    d.send('control', JSON.stringify({ k: 1 }));
    d.send('state', JSON.stringify({ n: 1, s: 'y'.repeat(400) }));
    await wait(100);
    const msgs = events.filter((e) => e.type === 'message');
    // Keepalives are the app's business, not the page's.
    expect(msgs.map((e) => e.type === 'message' && e.ch)).toEqual(['event', 'state']);
  });

  it('keeps the link alive both ways, and drops a desktop that goes silent for 3 s', async () => {
    const { native, desktop, events } = rig();
    native.ble.serve({ name: 'DQK7RM', onEvent: (e) => events.push(e) });
    await wait(500);
    const d = await connectDesktop(desktop);
    await wait(2500);
    expect(d.got.filter(([, t]) => t === '{"k":1}').length).toBeGreaterThanOrEqual(2);
    await wait(1000);
    expect(events.at(-1)).toMatchObject({ type: 'disconnected', reason: 'silent' });
    expect(d.server.connected).toBe(false);
  });

  it('stats come about once a second while connected', async () => {
    const { native, desktop, events } = rig();
    native.ble.serve({ name: 'DQK7RM', onEvent: (e) => events.push(e) });
    await wait(500);
    const d = await connectDesktop(desktop);
    d.send('control', '{"k":1}');
    await wait(1100);
    expect(events.find((e) => e.type === 'stats')).toMatchObject({ mtu: 182, receivedFrames: 1 });
  });

  it('paused (the app in the background): tells the desktop, holds events for the page, sends nothing from it', async () => {
    const { native, desktop, events, app } = rig();
    const server = native.ble.serve({ name: 'DQK7RM', onEvent: (e) => events.push(e) });
    await wait(500);
    const d = await connectDesktop(desktop);
    await wait(20);
    app.pause();
    await wait(50);
    expect(d.got).toContainEqual(['control', '{"pause":true}']);
    server.send('state', '{"i":1}');
    d.send('event', '{"event":"round over"}');
    d.send('state', '{"n":1}');
    await wait(50);
    const before = events.length;
    expect(d.got.some(([ch]) => ch === 'state')).toBe(false);
    app.unpause();
    await wait(50);
    expect(d.got.at(-1)).toEqual(['control', '{"pause":false}']);
    // The event waited for the page; the stale snapshot didn't.
    expect(events.slice(before)).toEqual([{ type: 'message', ch: 'event', data: '{"event":"round over"}' }]);
  });

  it('out of range: both ends see the drop, the phone hides for a while, then can be connected again', async () => {
    const { native, desktop, events, app } = rig();
    native.ble.serve({ name: 'DQK7RM', onEvent: (e) => events.push(e) });
    await wait(500);
    const d = await connectDesktop(desktop);
    const dropped = vi.fn();
    d.device.addEventListener('gattserverdisconnected', dropped);
    app.outOfRange(5000);
    await wait(20);
    expect(dropped).toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ type: 'disconnected', reason: 'out of range' });
    const early = d.server.connect();
    const failed = expect(early).rejects.toMatchObject({ name: 'NetworkError' });
    await wait(3100);
    await failed;
    await wait(2500);
    await d.server.connect();
    expect(d.server.connected).toBe(true);
  });

  it('Bluetooth off drops the link and says so; one desktop at a time', async () => {
    const { native, desktop, events, app, radio } = rig();
    const second = fakeBluetooth({ radio });
    native.ble.serve({ name: 'DQK7RM', onEvent: (e) => events.push(e) });
    await wait(500);
    const dev2 = await second.requestDevice({ filters: [{ namePrefix: 'DQK7RM' }] });
    const d = await connectDesktop(desktop);
    await expect(dev2.gatt.connect()).rejects.toThrow(/busy/);
    app.powerOff();
    await wait(20);
    expect(events.slice(-2)).toEqual([
      { type: 'disconnected', reason: 'bluetooth off' },
      { type: 'state', state: 'poweredOff' },
    ]);
    expect(d.server.connected).toBe(false);
  });

  it('the chooser lists only phones advertising the room, and a cancelled chooser is NotFoundError', async () => {
    const { native, desktop } = rig();
    native.ble.serve({ name: 'DQK7RM', onEvent: () => {} });
    await wait(500);
    expect(desktop.nearby.map((p) => p.name)).toEqual(['DQK7RM']);
    const other = desktop.requestDevice({ filters: [{ services: [STACKS_GAME_SERVICE], namePrefix: 'DQAAAA' }] });
    const failed = expect(other).rejects.toMatchObject({ name: 'NotFoundError' });
    await wait(1600);
    await failed;
  });

  it('stop says goodbye and stops advertising', async () => {
    const { native, desktop } = rig();
    const server = native.ble.serve({ name: 'DQK7RM', onEvent: () => {} });
    await wait(500);
    const d = await connectDesktop(desktop);
    server.stop();
    await wait(50);
    expect(d.got.at(-1)).toEqual(['control', '{"bye":true}']);
    expect(d.server.connected).toBe(false);
    expect(desktop.nearby).toEqual([]);
  });
});

describe('broadcastRadio (the demo\'s radio across tabs)', () => {
  it('each listener hears each message once: this tab\'s and other tabs\'', async () => {
    vi.useRealTimers();
    const { broadcastRadio } = await import('../src/index');
    const tabA = broadcastRadio('stacks-test-radio');
    const tabB = broadcastRadio('stacks-test-radio');
    const heardA: unknown[] = [];
    const heardB: unknown[] = [];
    const offA = tabA.listen((m) => heardA.push(m));
    const offB = tabB.listen((m) => heardB.push(m));
    tabA.post({ t: 'gone', id: 'p1' });
    await new Promise((r) => setTimeout(r, 50));
    expect(heardA).toEqual([{ t: 'gone', id: 'p1' }]);
    expect(heardB).toEqual([{ t: 'gone', id: 'p1' }]);
    offA();
    offB();
  });
});
