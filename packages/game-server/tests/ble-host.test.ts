import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBle, fakeBluetooth, getNative, installFakeNative, memoryRadio, readControl, type BleServeEvent, type FakeRadio } from '@stacks/native';
import { BleHost, bleSupport, REJOIN_GRACE_MS } from '../src/index';
import { setup } from './helpers';

const ANN = 'u_ann';
const BOB = 'u_bob';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-06-01T12:00:00Z'));
});
afterEach(() => vi.useRealTimers());

/**
 * A phone running the pretend app, with a page that does what `@stacks/web`'s local link does:
 * serve `DQ<code>`, say hello with the ticket (or the resume token), keep what the host sends.
 */
function phone(radio: FakeRadio, ticket: () => Promise<string>, code = 'K7RM') {
  const app = fakeBle({ radio });
  const page: Record<string, unknown> = {};
  installFakeNative(app.handlers, page as never, { version: '1.3.0' });
  const native = getNative(page as never);
  const seen = { events: [] as Record<string, unknown>[], states: [] as { n: number; s: unknown }[], control: [] as Record<string, unknown>[], link: [] as string[] };
  let resume: string | null = null;
  const server = native.ble.serve({
    name: `DQ${code}`,
    onEvent: (e: BleServeEvent) => {
      if (e.type === 'connected') {
        seen.link.push('connected');
        void (async () => server.send('control', JSON.stringify({ hello: resume ? { resume } : { ticket: await ticket() } })))();
      } else if (e.type === 'disconnected') seen.link.push(`disconnected: ${e.reason}`);
      else if (e.type === 'message') {
        if (e.ch === 'state') seen.states.push(JSON.parse(e.data));
        else if (e.ch === 'event') seen.events.push(JSON.parse(e.data));
        else {
          const c = readControl(e.data) as Record<string, unknown>;
          seen.control.push(c);
          if (typeof c.resume === 'string') resume = c.resume;
          // As nativeLocalLink: a resume whose seat is gone, so join again with the ticket.
          if (c.refused === 'ticket' && resume) {
            resume = null;
            void (async () => server.send('control', JSON.stringify({ hello: { ticket: await ticket() } })))();
          }
        }
      }
    },
  });
  return {
    app,
    seen,
    input: (i: unknown) => server.send('state', JSON.stringify({ i })),
    event: (event: unknown) => server.send('event', JSON.stringify({ event })),
    stop: () => server.stop(),
  };
}

/**
 * Ticket checks and signing use WebCrypto, which finishes on the real event loop, not the fake
 * clock: every such promise is tracked, and time moves on only once they have all settled.
 */
const inFlight = new Set<Promise<unknown>>();
function track<T>(p: Promise<T>): Promise<T> {
  inFlight.add(p);
  void p.finally(() => inFlight.delete(p)).catch(() => {});
  return p;
}
async function settleCrypto() {
  for (let i = 0; i < 50; i++) {
    await vi.advanceTimersByTimeAsync(0);
    if (!inFlight.size) return;
    await Promise.allSettled([...inFlight]);
  }
}

async function rig() {
  const t = await setup();
  await t.server.start();
  const radio = memoryRadio();
  const bluetooth = fakeBluetooth({ radio });
  const server = { admit: (...a: Parameters<typeof t.server.admit>) => track(t.server.admit(...a)), forgetLink: t.server.forgetLink.bind(t.server) };
  const ticket = (...a: Parameters<typeof t.ticket>) => track(t.ticket(...a));
  const host = new BleHost({ server, roomCode: 'K7RM', bluetooth });
  /** Let `ms` pass for the radio (timers) and the game (ticks, every 50 ms). */
  const pass = async (ms: number) => {
    for (let at = 0; at < ms; at += 50) {
      t.advance(50);
      await vi.advanceTimersByTimeAsync(50);
      await settleCrypto();
    }
  };
  const add = async () => {
    const added = host.addPhone();
    await pass(200);
    return added;
  };
  return { t, radio, bluetooth, host, pass, add, server, ticket };
}

describe('BleHost: Bluetooth phones for a room hosted in this tab (#177)', () => {
  it('says whether this browser can add phones', async () => {
    expect(await bleSupport(undefined)).toBe('no-api');
    expect(await bleSupport({} as never)).toBe('no-api');
    expect(await bleSupport(fakeBluetooth({ radio: memoryRadio(), available: false }))).toBe('no-adapter');
    expect(await bleSupport(fakeBluetooth({ radio: memoryRadio() }))).toBe('ok');
  });

  it('adds a phone from the chooser and seats it with its ticket; input, snapshots and events cross the link', async () => {
    const r = await rig();
    const p = phone(r.radio, () => r.ticket(ANN, 'Ann', { device: 'gun' }));
    await r.pass(500);
    const added = await r.add();
    expect(added).toMatchObject({ name: 'DQK7RM' });
    await r.pass(300);
    expect(r.host.phones).toMatchObject([{ status: 'live', player: { id: `${ANN}~gun`, device: 'gun' } }]);
    expect(p.seen.events[0]).toMatchObject({ welcome: { you: { id: `${ANN}~gun` }, rejoined: false } });
    expect(p.seen.control[0]).toHaveProperty('resume');

    p.input({ x: 1 });
    await r.pass(200);
    expect(r.t.server.host!.players.map((x) => x.id)).toEqual([`${ANN}~gun`]);
    const last = p.seen.states.at(-1)!.s as { seen: string[] };
    expect(last.seen).toContain('input Ann {"x":1}');

    // The game ticks at 20 Hz; the phone gets at most 15 snapshots a second.
    const before = p.seen.states.length;
    await r.pass(2000);
    const perSecond = (p.seen.states.length - before) / 2;
    expect(perSecond).toBeGreaterThan(8);
    expect(perSecond).toBeLessThanOrEqual(15);
    expect(r.host.phones[0]!.stats).toMatchObject({ mtu: 182 });
    expect(r.host.phones[0]!.stats.snapshotsPerSec).toBeLessThanOrEqual(15);

    p.event('finish');
    await r.pass(300);
    expect(p.seen.events.at(-1)).toMatchObject({ over: { reason: 'finished' } });
  });

  it('on a Chrome without maxWriteWithoutResponseSize (before 160), learns the frame size from the phone after subscribing', async () => {
    const t = await setup();
    await t.server.start();
    const radio = memoryRadio();
    const host = new BleHost({ server: { admit: (...a) => track(t.server.admit(...a)), forgetLink: t.server.forgetLink.bind(t.server) }, roomCode: 'K7RM', bluetooth: fakeBluetooth({ radio, knowsWriteSize: false }) });
    const p = phone(radio, () => track(t.ticket(ANN, 'Ann', { device: 'gun' })));
    for (let i = 0; i < 10; i++) {
      t.advance(50);
      await vi.advanceTimersByTimeAsync(50);
      await settleCrypto();
    }
    const added = host.addPhone();
    for (let i = 0; i < 20; i++) {
      t.advance(50);
      await vi.advanceTimersByTimeAsync(50);
      await settleCrypto();
    }
    await added;
    expect(host.phones).toMatchObject([{ status: 'live', stats: { mtu: 182 } }]);
    expect(p.seen.events[0]).toHaveProperty('welcome');
    host.close();
  });

  it('refuses a phone without a valid ticket at seating: a forged one hears nothing, an expired one hears why', async () => {
    const r = await rig();
    const forger = phone(r.radio, () => r.ticket(ANN, 'Ann', { key: 'not-the-room-key' }));
    await r.pass(500);
    await r.add();
    await r.pass(600);
    expect(r.host.phones).toMatchObject([{ status: 'refused', refusal: 'forged', player: null }]);
    expect(forger.seen.control).toEqual([]);
    expect(forger.seen.link).toContain('disconnected: closed');
    expect(r.t.server.host!.players).toEqual([]);
    forger.stop();

    const radio2 = memoryRadio();
    const host2 = new BleHost({ server: r.server, roomCode: 'K7RM', bluetooth: fakeBluetooth({ radio: radio2 }) });
    const old = await r.ticket(BOB, 'Bob', { exp: Math.floor(Date.now() / 1000) - 1 });
    const late = phone(radio2, async () => old);
    await r.pass(500);
    const added = host2.addPhone();
    await r.pass(800);
    await added;
    expect(host2.phones).toMatchObject([{ status: 'refused', refusal: 'ticket' }]);
    expect(late.seen.control).toEqual([{ refused: 'ticket' }]);
    host2.close();
  });

  it('a short pause (the app in the background) keeps the seat: back within 20 s, the same seat, rejoined', async () => {
    const r = await rig();
    const p = phone(r.radio, () => r.ticket(ANN, 'Ann', { device: 'gun' }));
    await r.pass(500);
    await r.add();
    await r.pass(300);
    p.app.pause();
    await r.pass(200);
    expect(r.host.phones[0]!.status).toBe('paused');
    await r.pass(10_000);
    p.app.unpause();
    await r.pass(300);
    expect(r.host.phones[0]!.status).toBe('live');
    expect(p.seen.events.filter((e) => 'welcome' in e).map((e) => (e.welcome as { rejoined: boolean }).rejoined)).toEqual([false, true]);
    expect((r.t.server.host!.players)).toHaveLength(1);
  });

  it('away longer than 20 s ends the seat cleanly: "game over" (left), goodbye, closed', async () => {
    const r = await rig();
    const p = phone(r.radio, () => r.ticket(ANN, 'Ann', { device: 'gun' }));
    await r.pass(500);
    await r.add();
    await r.pass(300);
    p.app.pause();
    await r.pass(REJOIN_GRACE_MS + 1500);
    p.app.unpause();
    await r.pass(300);
    expect(p.seen.events.at(-1)).toEqual({ over: { reason: 'left' } });
    expect(r.t.server.host!.players).toEqual([]);
    expect(r.host.phones[0]!.status).toBe('closed');
  });

  it('out of range for a few seconds: reconnects with no click and takes the seat back with the resume token', async () => {
    const r = await rig();
    const p = phone(r.radio, () => {
      throw new Error('offline: no new ticket');
    });
    // The first hello needs a ticket; after that the phone has no network at all.
    let first = true;
    const ticket = await r.ticket(ANN, 'Ann', { device: 'gun' });
    p.stop();
    const q = phone(r.radio, async () => {
      if (!first) throw new Error('offline');
      first = false;
      return ticket;
    });
    await r.pass(500);
    await r.add();
    await r.pass(300);
    expect(r.host.phones[0]!.status).toBe('live');
    q.app.outOfRange(4000);
    await r.pass(300);
    expect(r.host.phones[0]!.status).toBe('away');
    await r.pass(8000);
    expect(r.host.phones[0]!.status).toBe('live');
    expect(q.seen.events.filter((e) => 'welcome' in e).map((e) => (e.welcome as { rejoined: boolean }).rejoined)).toEqual([false, true]);
  });

  it('gone past the grace: stops trying and says the phone is lost (add it again)', async () => {
    const r = await rig();
    const p = phone(r.radio, () => r.ticket(ANN, 'Ann', { device: 'gun' }));
    await r.pass(500);
    await r.add();
    await r.pass(300);
    p.app.outOfRange(60_000);
    await r.pass(REJOIN_GRACE_MS + 3000);
    expect(r.host.phones[0]!.status).toBe('lost');
    expect(r.t.server.host!.players).toEqual([]);
  });

  it('picking a phone that is already playing changes nothing: same seat, no reconnect', async () => {
    const r = await rig();
    const p = phone(r.radio, () => r.ticket(ANN, 'Ann', { device: 'gun' }));
    await r.pass(500);
    await r.add();
    await r.pass(300);
    const statuses: string[] = [];
    r.host.subscribe(() => statuses.push(r.host.phones[0]!.status));
    const again = r.host.addPhone();
    await r.pass(2000);
    expect(await again).toMatchObject({ status: 'live' });
    expect(statuses.every((s) => s === 'live')).toBe(true);
    expect(p.seen.link).toEqual(['connected']);
    expect(p.seen.events.filter((e) => 'welcome' in e)).toHaveLength(1);
  });

  it('a phone that never connects (gone while the chooser was open) is not left in the list', async () => {
    const r = await rig();
    const p = phone(r.radio, () => r.ticket(ANN, 'Ann'));
    await r.pass(500);
    p.app.outOfRange(30_000);
    const added = r.host.addPhone();
    const failed = expect(added).rejects.toMatchObject({ name: 'NetworkError' });
    await r.pass(6000);
    await failed;
    expect(r.host.phones).toEqual([]);
  });

  it('a lost phone added again is seated on the first try: its stale resume is refused, it joins with its ticket', async () => {
    const r = await rig();
    const p = phone(r.radio, () => r.ticket(ANN, 'Ann', { device: 'gun' }));
    await r.pass(500);
    await r.add();
    await r.pass(300);
    p.app.outOfRange(REJOIN_GRACE_MS + 4000);
    await r.pass(REJOIN_GRACE_MS + 5000);
    expect(r.host.phones[0]!.status).toBe('lost');
    await r.add();
    await r.pass(1000);
    expect(r.host.phones).toMatchObject([{ status: 'live', refusal: null }]);
    expect(p.seen.control.some((c) => c.refused === 'ticket')).toBe(true);
    expect(p.seen.events.filter((e) => 'welcome' in e).map((e) => (e.welcome as { rejoined: boolean }).rejoined)).toEqual([false, false]);
  });

  it('an away phone picked again while still out of reach keeps trying by itself, then is lost', async () => {
    const r = await rig();
    const p = phone(r.radio, () => r.ticket(ANN, 'Ann', { device: 'gun' }));
    await r.pass(500);
    await r.add();
    await r.pass(300);
    p.app.outOfRange(60_000);
    await r.pass(100);
    expect(r.host.phones[0]!.status).toBe('away');
    const again = r.host.addPhone();
    const failed = expect(again).rejects.toBeTruthy();
    await r.pass(6000);
    await failed;
    await r.pass(REJOIN_GRACE_MS);
    expect(r.host.phones[0]!.status).toBe('lost');
  });

  it('two phones at once, each in its own seat', async () => {
    const r = await rig();
    const radioB = memoryRadio();
    const a = phone(r.radio, () => r.ticket(ANN, 'Ann', { device: 'gun' }));
    const b = phone(radioB, () => r.ticket(BOB, 'Bob', { device: 'gun-2' }));
    const hostB = new BleHost({ server: r.server, roomCode: 'K7RM', bluetooth: fakeBluetooth({ radio: radioB }) });
    await r.pass(500);
    await r.add();
    const addB = hostB.addPhone();
    await r.pass(500);
    await addB;
    a.input({ a: 1 });
    b.input({ b: 1 });
    await r.pass(300);
    expect(r.t.server.host!.players.map((x) => x.id).sort()).toEqual([`${ANN}~gun`, `${BOB}~gun-2`]);
    const seen = (p: typeof a) => (p.seen.states.at(-1)!.s as { seen: string[] }).seen;
    expect(seen(a)).toEqual(expect.arrayContaining(['input Ann {"a":1}', 'input Bob {"b":1}']));
    expect(seen(b)).toEqual(expect.arrayContaining(['input Ann {"a":1}', 'input Bob {"b":1}']));
    hostB.close();
  });

  it('a cancelled chooser adds nothing; close lets every phone go with a goodbye', async () => {
    const r = await rig();
    const none = r.host.addPhone();
    await r.pass(1600);
    expect(await none).toBeNull();
    expect(r.host.phones).toEqual([]);
    const p = phone(r.radio, () => r.ticket(ANN, 'Ann'));
    await r.pass(500);
    await r.add();
    await r.pass(300);
    r.host.close();
    await r.pass(600);
    // The app takes "bye" itself: the page hears the desktop closed the link, not that it dropped.
    expect(p.seen.link.at(-1)).toBe('disconnected: closed');
    await expect(r.host.addPhone()).rejects.toThrow(/over/);
  });
});
