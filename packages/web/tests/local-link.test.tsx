import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BLE_DOWN_CHARACTERISTIC,
  BLE_UP_CHARACTERISTIC,
  encodeFrames,
  fakeBle,
  fakeBluetooth,
  FrameReader,
  getNative,
  installFakeNative,
  memoryRadio,
  NativeError,
  STACKS_GAME_SERVICE,
  type BleChannel,
} from '@stacks/native';
import {
  ApiError,
  GameRoomClient,
  LOCAL_CHECK_MS,
  LOCAL_PERMISSION_CHECK_MS,
  LOCAL_SCREEN_GIVE_UP_MS,
  LOCAL_SCREEN_GRACE_MS,
  nativeLocalLink,
  registerLocalPhones,
  useLocalPhones,
  type GameRoomSnapshot,
  type GameSignaling,
  type LocalLinkFactory,
  type LocalLinkStatus,
  type LocalPhonesHost,
  type LocalPhoneView,
} from '../src/index';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** The screen's end, by hand: connect to the phone and talk frames. */
async function screenSide(bluetooth: ReturnType<typeof fakeBluetooth>, code: string) {
  const device = await bluetooth.requestDevice({ filters: [{ services: [STACKS_GAME_SERVICE], namePrefix: `DQ${code}` }] });
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(STACKS_GAME_SERVICE);
  const up = await service.getCharacteristic(BLE_UP_CHARACTERISTIC);
  const down = await service.getCharacteristic(BLE_DOWN_CHARACTERISTIC);
  const got: [BleChannel, unknown][] = [];
  const reader = new FrameReader({ onMessage: (ch, t) => got.push([ch, JSON.parse(t)]), onBroken: () => got.push(['control', 'BROKEN']) });
  up.addEventListener('characteristicvaluechanged', (ev) => {
    const v = (ev.target as { value: DataView }).value;
    reader.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  });
  await up.startNotifications();
  const seq: Record<string, number> = { control: 0, state: 0, event: 0 };
  let chain = Promise.resolve();
  const send = (ch: BleChannel, msg: unknown) => {
    const frames = encodeFrames(ch, seq[ch]!++, JSON.stringify(msg), 182);
    chain = chain.then(async () => {
      for (const f of frames) await down.writeValueWithoutResponse(f);
    });
  };
  return { device, server, got, send };
}

function phone(opts: { version?: string; ticket?: () => Promise<string>; authorization?: 'allowed' | 'denied' | 'notDetermined' } = {}) {
  const radio = memoryRadio();
  const app = fakeBle({ radio, ...(opts.authorization ? { authorization: opts.authorization } : {}) });
  const page: Record<string, unknown> = {};
  installFakeNative(app.handlers, page as never, { version: opts.version ?? '1.3.0' });
  const statuses: [LocalLinkStatus, string | undefined][] = [];
  const messages: [string, unknown][] = [];
  let tickets = 0;
  const link = nativeLocalLink(getNative(page as never))({
    roomCode: 'K7RM',
    ticket: opts.ticket ?? (async () => `ticket-${++tickets}`),
    events: { onMessage: (ch, d) => messages.push([ch, JSON.parse(d)]), onStatus: (s, d) => statuses.push([s, d]) },
  });
  return { radio, app, link, statuses, messages, bluetooth: fakeBluetooth({ radio }) };
}

describe('nativeLocalLink (the phone\'s end, #177)', () => {
  it('advertises DQ<code>, says hello with a ticket, keeps the resume token and says hello with it next time', async () => {
    const p = phone();
    expect(p.link.name).toBe('DQK7RM');
    await wait(500);
    const s = await screenSide(p.bluetooth, 'K7RM');
    await wait(50);
    expect(p.statuses.map(([st]) => st)).toContain('connected');
    expect(s.got).toEqual([['control', { hello: { ticket: 'ticket-1' } }]]);

    s.send('control', { resume: 'sgr1.abc' });
    s.send('event', { welcome: { rejoined: false } });
    s.send('state', { n: 1, s: {} });
    await wait(50);
    expect(p.messages).toEqual([
      ['event', { welcome: { rejoined: false } }],
      ['state', { n: 1, s: {} }],
    ]);
    p.link.send('state', JSON.stringify({ i: 1 }));
    await wait(50);
    expect(s.got.at(-1)).toEqual(['state', { i: 1 }]);

    // The screen goes and comes back: the phone hears "away", then says hello with the resume token.
    s.server.disconnect();
    await wait(50);
    expect(p.statuses.at(-1)).toEqual(['away', 'closed']);
    const again = await screenSide(p.bluetooth, 'K7RM');
    await wait(50);
    expect(again.got).toEqual([['control', { hello: { resume: 'sgr1.abc' } }]]);
  });

  it('back from a pause, the host\'s own resume refused: the phone says hello with a ticket at once, not "refused"', async () => {
    const p = phone();
    await wait(500);
    const s = await screenSide(p.bluetooth, 'K7RM');
    await wait(50);
    // Seated with the ticket; the host resumes the seat itself on { pause: false } and is told no.
    s.send('control', { resume: 'sgr1.abc' });
    s.send('control', { refused: 'ticket' });
    await wait(50);
    expect(s.got.at(-1)).toEqual(['control', { hello: { ticket: 'ticket-2' } }]);
    expect(p.statuses.some(([st]) => st === 'refused')).toBe(false);
  });

  it('no ticket to say hello with: refused, and the screen\'s hang-up after it is not "away"', async () => {
    const p = phone({ ticket: async () => Promise.reject(new Error('offline')) });
    await wait(500);
    const s = await screenSide(p.bluetooth, 'K7RM');
    await wait(50);
    expect(p.statuses.at(-1)).toEqual(['refused', 'ticket']);
    s.server.disconnect();
    await wait(50);
    expect(p.statuses.at(-1)).toEqual(['refused', 'ticket']);
  });

  it('Bluetooth not allowed: says so, then serves by itself once the person allows it (in Settings)', async () => {
    const p = phone({ authorization: 'denied' });
    await wait(100);
    expect(p.statuses.at(-1)).toEqual(['bluetooth_denied', 'forbidden']);
    expect(p.app.serving).toBeNull();
    await wait(LOCAL_PERMISSION_CHECK_MS * 2);
    expect(p.app.serving).toBeNull();
    p.app.allow();
    await wait(LOCAL_PERMISSION_CHECK_MS + 100);
    expect(p.app.serving).toMatchObject({ name: 'DQK7RM' });
    p.link.stop();
  });

  it('an app that does not declare `bluetooth` (every ble call forbidden) is unsupported, not "allow it in Settings", and does not poll', async () => {
    const page: Record<string, unknown> = {};
    let calls = 0;
    const no = () => {
      calls++;
      throw new NativeError('forbidden', 'This app did not declare bluetooth');
    };
    installFakeNative({ 'ble.serve': no, 'ble.status': no } as never, page as never, { version: '1.3.0' });
    const statuses: [LocalLinkStatus, string | undefined][] = [];
    const link = nativeLocalLink(getNative(page as never))({ roomCode: 'K7RM', ticket: async () => 't', events: { onMessage: () => {}, onStatus: (s, d) => statuses.push([s, d]) } });
    await wait(100);
    expect(statuses.at(-1)).toEqual(['unsupported', 'forbidden']);
    const before = calls;
    await wait(LOCAL_PERMISSION_CHECK_MS * 3);
    expect(calls).toBe(before);
    link.stop();
  });

  it('a ticket refused, with no resume held, is final: told why, and the page still says so after the hang-up', async () => {
    const p = phone();
    await wait(500);
    const s = await screenSide(p.bluetooth, 'K7RM');
    await wait(50);
    s.send('control', { refused: 'ticket' });
    await wait(50);
    expect(p.statuses.at(-1)).toEqual(['refused', 'ticket']);
    s.server.disconnect();
    await wait(50);
    expect(p.statuses.at(-1)).toEqual(['refused', 'ticket']);
  });

  it('a resume refused because its seat is gone: says hello again with a ticket on the same connection', async () => {
    const p = phone();
    await wait(500);
    const s = await screenSide(p.bluetooth, 'K7RM');
    await wait(50);
    s.send('control', { resume: 'sgr1.abc' });
    await wait(50);
    s.server.disconnect();
    await wait(50);
    const again = await screenSide(p.bluetooth, 'K7RM');
    await wait(50);
    expect(again.got).toEqual([['control', { hello: { resume: 'sgr1.abc' } }]]);
    again.send('control', { refused: 'ticket' });
    await wait(50);
    expect(again.got.at(-1)).toEqual(['control', { hello: { ticket: 'ticket-2' } }]);
    expect(p.statuses.some(([st]) => st === 'refused')).toBe(false);
  });

  it('says the radio is off when it already was before serving began', async () => {
    const radio = memoryRadio();
    const app = fakeBle({ radio, state: 'poweredOff' });
    const page: Record<string, unknown> = {};
    installFakeNative(app.handlers, page as never, { version: '1.3.0' });
    const statuses: LocalLinkStatus[] = [];
    nativeLocalLink(getNative(page as never))({ roomCode: 'K7RM', ticket: async () => 't', events: { onMessage: () => {}, onStatus: (s) => statuses.push(s) } });
    await wait(10);
    expect(statuses).toEqual(['bluetooth_off']);
  });

  it('says what the radio is doing: off, and back on (waiting)', async () => {
    const p = phone();
    await wait(500);
    p.app.powerOff();
    await wait(20);
    expect(p.statuses.at(-1)![0]).toBe('bluetooth_off');
    p.app.powerOn();
    await wait(20);
    expect(p.statuses.at(-1)![0]).toBe('waiting');
  });

  it('in a browser or an app before 1.3.0: unsupported, and sending does nothing', async () => {
    const statuses: LocalLinkStatus[] = [];
    const link = nativeLocalLink(getNative({} as never))({ roomCode: 'K7RM', ticket: async () => 't', events: { onMessage: () => {}, onStatus: (s) => statuses.push(s) } });
    await wait(0);
    expect(statuses).toEqual(['unsupported']);
    link.send('state', '{}');
    link.stop();
  });

  it('stop says goodbye to the screen and stops advertising', async () => {
    const p = phone();
    await wait(500);
    const s = await screenSide(p.bluetooth, 'K7RM');
    await wait(50);
    p.link.stop();
    await wait(50);
    expect(s.got.at(-1)).toEqual(['control', { bye: true }]);
    expect(p.bluetooth.nearby).toEqual([]);
  });
});

describe('GameRoomClient in a local room', () => {
  /** A local link in memory: the test plays the host. */
  function fakeLocal() {
    const made: { opts: Parameters<LocalLinkFactory>[0]; sent: [string, unknown][]; stopped: boolean }[] = [];
    const factory: LocalLinkFactory = (opts) => {
      const entry = { opts, sent: [] as [string, unknown][], stopped: false };
      made.push(entry);
      return { name: `DQ${opts.roomCode}`, send: (ch, d) => void entry.sent.push([ch, JSON.parse(d)]), stop: () => void (entry.stopped = true) };
    };
    return { made, factory };
  }

  function setup(opts: { host?: 'local'; roomHost?: string; code?: string | null; factory?: LocalLinkFactory | null } = {}) {
    const local = fakeLocal();
    const changes: GameRoomSnapshot[] = [];
    const states: unknown[] = [];
    let joins = 0;
    const roomStatus = { current: 'open' };
    const signaling: GameSignaling = { listen: () => () => {}, sender: () => ({ publish: async () => {}, close: () => {} }) };
    const api = {
      get: vi.fn(async () => ({ room: { id: 'r1', status: roomStatus.current, code: 'K7RM', ...(opts.roomHost ? { host: opts.roomHost } : {}) } })),
      post: vi.fn(async (path: string) =>
        path.endsWith('/join')
          ? {
              ticket: `ticket-${++joins}`,
              expiresAt: new Date(Date.now() + 300_000).toISOString(),
              iceServers: [],
              channels: { room: 'room/r1', toServer: 'room/r1/to-server', toMe: 'room/r1/to/u_ann' },
              player: { id: 'u_ann~gun', userId: 'u_ann', device: 'gun', name: 'Ann' },
              room: { ...(opts.code === null ? {} : { code: opts.code ?? 'K7RM' }), ...(opts.roomHost ? { host: opts.roomHost } : {}) },
            }
          : { ok: true },
      ),
    };
    const createPeer = vi.fn();
    const client = new GameRoomClient({
      roomId: 'r1',
      device: 'gun',
      api: api as never,
      signaling,
      createPeer,
      ...(opts.factory === null ? {} : { createLocalLink: opts.factory ?? local.factory }),
      ...(opts.host ? { host: opts.host } : {}),
      onState: (s) => states.push(s),
      onEvent: () => {},
      onChange: (s) => changes.push(s),
    });
    return { client, local, changes, states, api, createPeer, roomStatus, start: async () => (client.start(), await wait(0)) };
  }

  it('joins through the API once, then goes over the local link and never opens WebRTC', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    expect(t.createPeer).not.toHaveBeenCalled();
    expect(t.client.current).toMatchObject({ transport: 'local', status: 'connecting', local: { name: 'DQK7RM', status: 'waiting' } });
    const link = t.local.made[0]!;
    expect(await link.opts.ticket()).toBe('ticket-1');
    expect(t.api.post).toHaveBeenCalledTimes(1);

    link.opts.events.onStatus('connected');
    link.opts.events.onMessage('event', JSON.stringify({ welcome: { you: { id: 'u_ann~gun', name: 'Ann' }, players: [], tickHz: 60, rejoined: false } }));
    expect(t.client.current).toMatchObject({ status: 'live', local: { status: 'connected' } });
    link.opts.events.onMessage('state', JSON.stringify({ n: 3, t: 1, s: { x: 1 } }));
    expect(t.states).toEqual([{ x: 1 }]);
    t.client.sendInput({ q: 1 });
    t.client.sendEvent({ shot: 1 });
    // RTT pings go over the link's reliable channel too.
    expect(link.sent[0]).toEqual(['event', { ping: 0 }]);
    expect(link.sent.slice(1)).toEqual([
      ['state', { i: { q: 1 } }],
      ['event', { event: { shot: 1 } }],
    ]);
  });

  it('a room the API marks local is local without being told; no code or no link factory is offline("local")', async () => {
    const t = setup({ roomHost: 'local' });
    await t.start();
    expect(t.client.current.transport).toBe('local');
    const noCode = setup({ host: 'local', code: null });
    await noCode.start();
    expect(noCode.client.current).toMatchObject({ status: 'offline', error: 'local' });
    const noLink = setup({ host: 'local', factory: null });
    await noLink.start();
    expect(noLink.client.current).toMatchObject({ status: 'offline', error: 'local' });
  });

  it('the screen going away is "connecting" (the seat is kept), back is live again', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    const welcome = (rejoined: boolean) => JSON.stringify({ welcome: { you: { id: 'u_ann~gun', name: 'Ann' }, players: [], tickHz: 60, rejoined } });
    link.opts.events.onMessage('event', welcome(false));
    link.opts.events.onStatus('away', 'out of range');
    expect(t.client.current).toMatchObject({ status: 'connecting', local: { status: 'away', detail: 'out of range' } });
    link.opts.events.onMessage('event', welcome(true));
    expect(t.client.current.status).toBe('live');
  });

  it('not live, it asks the API now and then: a room that ended while the screen was out of reach ends here too', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const gets = t.api.get.mock.calls.length;
    await wait(LOCAL_CHECK_MS);
    expect(t.api.get.mock.calls.length).toBe(gets + 1);
    expect(t.client.current.status).toBe('connecting');
    t.roomStatus.current = 'ended';
    await wait(LOCAL_CHECK_MS);
    expect(t.client.current.status).toBe('ended');
  });

  it('live, it leaves the API alone', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    t.local.made[0]!.opts.events.onMessage('event', JSON.stringify({ welcome: { you: { id: 'u_ann~gun', name: 'Ann' }, players: [], tickHz: 60, rejoined: false } }));
    const gets = t.api.get.mock.calls.length;
    await wait(LOCAL_CHECK_MS * 3);
    expect(t.api.get.mock.calls.length).toBe(gets);
  });

  it('the screen gone with no network: the phone keeps waiting through failed checks, then after 2 minutes the game is over here ("screen_gone")', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    link.opts.events.onMessage('event', JSON.stringify({ welcome: { you: { id: 'u_ann~gun', name: 'Ann' }, players: [], tickHz: 60, rejoined: false } }));
    t.api.get.mockRejectedValue(new Error('offline'));
    link.opts.events.onStatus('away', 'closed');
    await wait(LOCAL_SCREEN_GRACE_MS + 1000);
    // One failed call is not proof.
    expect(t.client.current.status).toBe('connecting');
    await wait(LOCAL_SCREEN_GIVE_UP_MS - LOCAL_SCREEN_GRACE_MS + LOCAL_CHECK_MS);
    expect(t.client.current).toMatchObject({ status: 'ended', over: { reason: 'screen_gone' } });
  });

  it('the screen gone past its grace but the room still on: keeps waiting (the screen can add it again); back in time: live', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    const welcome = (rejoined: boolean) => JSON.stringify({ welcome: { you: { id: 'u_ann~gun', name: 'Ann' }, players: [], tickHz: 60, rejoined } });
    link.opts.events.onMessage('event', welcome(false));
    link.opts.events.onStatus('away', 'out of range');
    await wait(LOCAL_SCREEN_GRACE_MS + 100);
    expect(t.client.current.status).toBe('connecting');
    link.opts.events.onMessage('event', welcome(false));
    expect(t.client.current.status).toBe('live');

    const u = setup({ host: 'local' });
    await u.start();
    const l2 = u.local.made[0]!;
    l2.opts.events.onMessage('event', welcome(false));
    u.api.get.mockRejectedValue(new Error('offline'));
    l2.opts.events.onStatus('away', 'out of range');
    await wait(5000);
    l2.opts.events.onMessage('event', welcome(true));
    await wait(LOCAL_SCREEN_GRACE_MS);
    expect(u.client.current.status).toBe('live');
  });

  it('with no network, the wait for the screen does not start polling, and a lapsed session later does not end a live game', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    const gets = () => t.api.get.mock.calls.length;
    t.api.get.mockRejectedValue(new Error('offline'));
    const before = gets();
    await wait(LOCAL_CHECK_MS);
    expect(gets()).toBe(before + 1);
    // No 5 s poll chain behind it: the next look is the next 15 s watch.
    await wait(LOCAL_CHECK_MS - 1000);
    expect(gets()).toBe(before + 1);
    link.opts.events.onMessage('event', JSON.stringify({ welcome: { you: { id: 'u_ann~gun', name: 'Ann' }, players: [], tickHz: 60, rejoined: false } }));
    expect(t.client.current.status).toBe('live');
    t.api.get.mockRejectedValue(new ApiError(401, 'signed out', 'UNAUTHORIZED'));
    await wait(LOCAL_CHECK_MS * 4);
    expect(t.client.current.status).toBe('live');
  });

  it('while waiting for the screen, the ticket is fetched again before it runs out (spec: every 45 s of 60)', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const joins = () => t.api.post.mock.calls.filter(([p]) => String(p).endsWith('/join')).length;
    expect(joins()).toBe(1);
    // The fake hands out 5-minute tickets: nothing until less than 20 s is left.
    await wait(LOCAL_CHECK_MS * 2);
    expect(joins()).toBe(1);
    vi.setSystemTime(Date.now() + 285_000);
    await wait(LOCAL_CHECK_MS);
    expect(joins()).toBe(2);
    t.api.post.mockRejectedValueOnce(new Error('offline'));
    expect(await t.local.made[0]!.opts.ticket()).toBe('ticket-2');
  });

  it('a hung network does not hold the hello: after 3 s the ticket in hand is used', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    vi.setSystemTime(Date.now() + 297_000);
    t.api.post.mockImplementation(() => new Promise(() => {}));
    let got: string | undefined;
    void link.opts.ticket().then((x) => (got = x));
    await wait(2900);
    expect(got).toBeUndefined();
    await wait(200);
    expect(got).toBe('ticket-1');
  });

  it('a ticket the host refuses is not handed out again: the next hello fetches a new one', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    expect(await link.opts.ticket()).toBe('ticket-1');
    link.opts.events.onStatus('refused', 'ticket');
    expect(await link.opts.ticket()).toBe('ticket-2');
  });

  it('once seated, the wait for the screen fetches no more tickets (join would bring back a seat record the room let go)', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    const joins = () => t.api.post.mock.calls.filter(([p]) => String(p).endsWith('/join')).length;
    link.opts.events.onMessage('event', JSON.stringify({ welcome: { you: { id: 'u_ann~gun', name: 'Ann' }, players: [], tickHz: 60, rejoined: false } }));
    link.opts.events.onStatus('away', 'closed');
    const before = joins();
    vi.setSystemTime(Date.now() + 290_000);
    await wait(LOCAL_CHECK_MS * 4);
    expect(joins()).toBe(before);
  });

  it('away for minutes with the API answering, then one failed call: still waiting (the give-up counts time with no answer)', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    link.opts.events.onMessage('event', JSON.stringify({ welcome: { you: { id: 'u_ann~gun', name: 'Ann' }, players: [], tickHz: 60, rejoined: false } }));
    link.opts.events.onStatus('away', 'closed');
    await wait(180_000);
    t.api.get.mockRejectedValueOnce(new Error('503'));
    await wait(LOCAL_CHECK_MS + 100);
    expect(t.client.current.status).toBe('connecting');
  });

  it('the room still on at the first check, then no network: the phone still gives up in the end', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    link.opts.events.onMessage('event', JSON.stringify({ welcome: { you: { id: 'u_ann~gun', name: 'Ann' }, players: [], tickHz: 60, rejoined: false } }));
    link.opts.events.onStatus('away', 'closed');
    await wait(LOCAL_SCREEN_GRACE_MS + 100);
    expect(t.client.current.status).toBe('connecting');
    t.api.get.mockRejectedValue(new Error('offline'));
    await wait(LOCAL_SCREEN_GIVE_UP_MS + LOCAL_CHECK_MS);
    expect(t.client.current).toMatchObject({ status: 'ended', over: { reason: 'screen_gone' } });
  });

  it('leaving while the screen check is in flight stays left, not "screen_gone"', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    link.opts.events.onMessage('event', JSON.stringify({ welcome: { you: { id: 'u_ann~gun', name: 'Ann' }, players: [], tickHz: 60, rejoined: false } }));
    let fail!: (e: Error) => void;
    t.api.get.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    link.opts.events.onStatus('away', 'closed');
    await wait(LOCAL_SCREEN_GRACE_MS);
    await t.client.leave();
    fail(new Error('offline'));
    await wait(0);
    expect(t.client.current).toMatchObject({ status: 'offline', error: 'left' });
  });

  it('a link refused while it was being made is stopped, not left advertising', async () => {
    let stopped = false;
    const eager: LocalLinkFactory = ({ roomCode, events }) => {
      events.onStatus('refused', 'full');
      return { name: `DQ${roomCode}`, send: () => {}, stop: () => void (stopped = true) };
    };
    const t = setup({ host: 'local', factory: eager });
    await t.start();
    expect(t.client.current).toMatchObject({ status: 'offline', error: 'full' });
    expect(stopped).toBe(true);
  });

  it('refusals: full and seats are offline, ended is ended', async () => {
    for (const [detail, want] of [
      ['full', { status: 'offline', error: 'full' }],
      ['seats', { status: 'offline', error: 'seats' }],
      ['ended', { status: 'ended' }],
    ] as const) {
      const t = setup({ host: 'local' });
      await t.start();
      t.local.made[0]!.opts.events.onStatus('refused', detail);
      expect(t.client.current).toMatchObject(want);
    }
  });

  it('a ticket close to expiry is fetched again; offline, the old one is handed over', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    const link = t.local.made[0]!;
    vi.setSystemTime(Date.now() + 299_000);
    expect(await link.opts.ticket()).toBe('ticket-2');
    t.api.post.mockRejectedValueOnce(new Error('offline'));
    vi.setSystemTime(Date.now() + 299_000);
    expect(await link.opts.ticket()).toBe('ticket-2');
  });

  it('stop() stops the link; a status reported while the factory runs is not lost', async () => {
    const t = setup({ host: 'local' });
    await t.start();
    t.client.stop();
    expect(t.local.made[0]!.stopped).toBe(true);

    const eager: LocalLinkFactory = ({ roomCode, events }) => {
      events.onStatus('unsupported');
      return { name: `DQ${roomCode}`, send: () => {}, stop: () => {} };
    };
    const u = setup({ host: 'local', factory: eager });
    await u.start();
    expect(u.client.current.local).toEqual({ name: 'DQK7RM', status: 'unsupported', detail: null });
  });
});

describe('useLocalPhones', () => {
  function fakeHost(support: 'ok' | 'no-api' | 'no-adapter' = 'ok') {
    let phones: LocalPhoneView[] = [];
    const subs = new Set<() => void>();
    const host: LocalPhonesHost & { set(p: LocalPhoneView[]): void } = {
      get phones() {
        return phones;
      },
      subscribe: (fn) => (subs.add(fn), () => void subs.delete(fn)),
      addPhone: vi.fn(async () => null),
      support: async () => support,
      set(p) {
        phones = p;
        for (const fn of subs) fn();
      },
    };
    return host;
  }
  const phoneView = (status: LocalPhoneView['status']): LocalPhoneView => ({
    id: 'd1',
    name: 'DQK7RM',
    status,
    refusal: null,
    player: null,
    stats: { inputsPerSec: 0, snapshotsPerSec: 0, dropped: 0, mtu: 182, upBytesPerSec: 0, downBytesPerSec: 0 },
  });

  function Screen({ roomId }: { roomId: string }) {
    const { support, phones, addPhone } = useLocalPhones(roomId);
    return (
      <div>
        <p>support: {support}</p>
        <p>phones: {phones.map((p) => p.status).join(',') || 'none'}</p>
        <button onClick={() => void addPhone()}>Add phone</button>
      </div>
    );
  }

  it('is no-host until this tab registers the room, then follows the host\'s phones', async () => {
    vi.useRealTimers();
    render(<Screen roomId="r9" />);
    expect(screen.getByText('support: no-host')).toBeTruthy();
    const host = fakeHost();
    let off = () => {};
    await act(async () => void (off = registerLocalPhones('r9', host)));
    expect(screen.getByText('support: ok')).toBeTruthy();
    await act(async () => host.set([phoneView('connecting')]));
    expect(screen.getByText('phones: connecting')).toBeTruthy();
    await act(async () => host.set([phoneView('live')]));
    expect(screen.getByText('phones: live')).toBeTruthy();
    await act(async () => screen.getByText('Add phone').click());
    expect(host.addPhone).toHaveBeenCalledTimes(1);
    await act(async () => off());
    expect(screen.getByText('support: no-host')).toBeTruthy();
    expect(screen.getByText('phones: none')).toBeTruthy();
  });

  it('passes on why not: no Web Bluetooth here, or no adapter', async () => {
    vi.useRealTimers();
    const off = registerLocalPhones('r10', fakeHost('no-api'));
    render(<Screen roomId="r10" />);
    await act(async () => {});
    expect(screen.getByText('support: no-api')).toBeTruthy();
    off();
  });
});
