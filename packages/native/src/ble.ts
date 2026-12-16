/**
 * `native.ble`'s shapes, and stand-ins for both ends of a Bluetooth game link so games, demos and
 * tests run with no hardware (#177):
 *
 * - `fakeBle({ radio })`: a pretend DashyHQ app serving the link (the phone), for `installFakeNative`.
 *   It frames, paces and keeps the link alive as the app's `BleServer.swift` does.
 * - `fakeBluetooth({ radio })`: a pretend `navigator.bluetooth` (the desktop) with a chooser that
 *   picks the first matching phone, or asks `choose`.
 * - They meet on a radio: `memoryRadio()` within one page, `broadcastRadio(name)` across tabs.
 */
import {
  BLE_DOWN_CHARACTERISTIC,
  BLE_INFO_CHARACTERISTIC,
  BLE_INFO_VERSION,
  BLE_UP_CHARACTERISTIC,
  FrameReader,
  KEEPALIVE_MS,
  MAX_FRAME_BYTES,
  MIN_FRAME_BYTES,
  Outbox,
  SILENCE_MS,
  STACKS_GAME_SERVICE,
  encodeText,
  readControl,
  type BleChannel,
} from './ble-wire';
import { NativeError, type FakeContext, type FakeHandlers } from './index';

/** CoreBluetooth's `CBManagerState`, by name. */
export type BleState = 'unknown' | 'resetting' | 'unsupported' | 'unauthorized' | 'poweredOff' | 'poweredOn';
/** CoreBluetooth's `CBManagerAuthorization` (`allowedAlways` as `allowed`). */
export type BleAuthorization = 'notDetermined' | 'restricted' | 'denied' | 'allowed';

/** About once a second while a desktop is connected. */
export interface BleStats {
  /** The largest frame the link takes (header included). */
  mtu: number;
  sentFrames: number;
  sentBytes: number;
  receivedFrames: number;
  receivedBytes: number;
  /** State messages replaced before they were sent. */
  dropped: number;
}

/** What `ble.serve`'s channel carries, in order. */
export type BleServeEvent =
  | { type: 'state'; state: BleState }
  /** A desktop connected and subscribed: frames flow. `mtu` is the largest frame either way. */
  | { type: 'connected'; mtu: number }
  /** It went: out of range, it closed, Bluetooth went off, or 3 s of silence. */
  | { type: 'disconnected'; reason: string }
  /** A whole message from the desktop. */
  | { type: 'message'; ch: BleChannel; data: string }
  | ({ type: 'stats' } & BleStats);

/** One batch on `ble.serve`'s channel (the app sends one per display frame). */
export interface BleBatch {
  events: BleServeEvent[];
}

// --- radios ------------------------------------------------------------------------------------------

/** What crosses a pretend radio. Both ends ignore what isn't theirs. */
export type RadioMessage =
  | { t: 'ad'; id: string; name: string; services: string[] }
  | { t: 'gone'; id: string }
  | { t: 'connect'; id: string; conn: string; frameBytes: number }
  /** `info` as read before a subscription (iOS: `mtu` 0), `infoSubscribed` after. */
  | { t: 'accept'; conn: string; info: string; infoSubscribed: string; frameBytes: number }
  | { t: 'reject'; conn: string; reason: string }
  | { t: 'sub'; conn: string }
  | { t: 'down'; conn: string; frame: Uint8Array }
  | { t: 'up'; conn: string; frame: Uint8Array }
  | { t: 'disc'; conn: string; from: 'central' | 'peripheral' };

export interface FakeRadio {
  post(message: RadioMessage): void;
  /** Hear everything posted (by anyone, including yourself). Returns the unsubscribe. */
  listen(fn: (message: RadioMessage) => void): () => void;
}

/** A radio within one page (tests): messages arrive on the next microtask. */
export function memoryRadio(): FakeRadio {
  const listeners = new Set<(m: RadioMessage) => void>();
  return {
    post(message) {
      queueMicrotask(() => {
        for (const fn of [...listeners]) fn(message);
      });
    },
    listen(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}

/** A radio across the tabs of one origin (the demo), over a `BroadcastChannel` called `name`. */
export function broadcastRadio(name: string): FakeRadio {
  const has = typeof BroadcastChannel !== 'undefined';
  let out: BroadcastChannel | null = null;
  const local = new Set<(m: RadioMessage) => void>();
  // Every BroadcastChannel but the sender hears a post, this tab's own included: skip ours.
  const me = Math.random().toString(36).slice(2);
  return {
    post(message) {
      // Other tabs hear it on their channels; this tab's listeners hear it here.
      if (has) {
        out ??= new BroadcastChannel(name);
        try {
          out.postMessage({ from: me, m: message });
        } catch {
          // closed under us
        }
      }
      queueMicrotask(() => {
        for (const fn of [...local]) fn(message);
      });
    },
    listen(fn) {
      local.add(fn);
      if (!has) return () => void local.delete(fn);
      // A channel of our own hears the other tabs (a BroadcastChannel never hears itself).
      const bc = new BroadcastChannel(name);
      bc.onmessage = (ev: MessageEvent<{ from: string; m: RadioMessage }>) => {
        if (ev.data && ev.data.from !== me && ev.data.m) fn(ev.data.m);
      };
      return () => {
        local.delete(fn);
        bc.close();
      };
    },
  };
}

/** A channel name the page may pick for `ble.serve`. */
const BLE_CHANNEL = /^ble-[a-z0-9-]{1,32}$/;
const randomId = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
const AD_EVERY_MS = 400;
const AD_FRESH_MS = 1500;

// --- the phone: a pretend app serving the link -----------------------------------------------------

export interface FakeBleOptions {
  radio: FakeRadio;
  /** The largest frame this phone takes (header included). Default 182 (an ATT MTU of 185). */
  frameBytes?: number;
  /** The connection interval, ms. Default 15. */
  intervalMs?: number;
  /** Frames the phone may notify per interval. Default 4. */
  framesPerInterval?: number;
  state?: BleState;
  authorization?: BleAuthorization;
  /** What `info.app` says. Default `1.3.0`. */
  appVersion?: string;
}

interface Serving {
  channel: string;
  name: string;
  id: string;
  ctx: FakeContext;
  conn: string | null;
  subscribed: boolean;
  frameBytes: number;
  outbox: Outbox;
  reader: FrameReader | null;
  lastSent: number;
  lastHeard: number;
  received: { frames: number; bytes: number };
  timers: ReturnType<typeof setInterval>[];
  hiddenUntil: number;
}

/**
 * A pretend app serving the game link, as `BleServer.swift` does: `installFakeNative(fake.handlers)`
 * on the phone's page. `pause()` / `unpause()` play the app going to the background and back;
 * `outOfRange(ms)` drops the link and hides the phone for a while; `powerOff()` / `powerOn()`;
 * `deny()` makes the permission `denied`.
 */
export function fakeBle(opts: FakeBleOptions) {
  const intervalMs = opts.intervalMs ?? 15;
  const perInterval = opts.framesPerInterval ?? 4;
  const myFrameBytes = Math.max(MIN_FRAME_BYTES, Math.min(MAX_FRAME_BYTES, opts.frameBytes ?? 182));
  let state: BleState = opts.state ?? 'poweredOn';
  let authorization: BleAuthorization = opts.authorization ?? 'allowed';
  let paused = false;
  let serving: Serving | null = null;
  let next = 1;
  let unlisten: (() => void) | null = null;

  // The page's JavaScript doesn't run in the background: what happens meanwhile waits for it (the
  // app's evaluateJavaScript calls queue the same way), except snapshots and stats, which go stale.
  let held: BleServeEvent[] = [];
  const emit = (s: Serving, e: BleServeEvent) => {
    if (paused) {
      if (e.type !== 'stats' && !(e.type === 'message' && e.ch === 'state')) held.push(e);
      return;
    }
    s.ctx.emit(s.channel, { events: [e] } satisfies BleBatch);
  };

  const post = (m: RadioMessage) => opts.radio.post(m);

  const drop = (s: Serving, reason: string, tell: boolean) => {
    if (!s.conn) return;
    if (tell) post({ t: 'disc', conn: s.conn, from: 'peripheral' });
    s.conn = null;
    s.subscribed = false;
    s.reader = null;
    s.outbox.reset();
    emit(s, { type: 'disconnected', reason });
  };

  const onRadio = (m: RadioMessage) => {
    const s = serving;
    if (!s || state !== 'poweredOn') return;
    if (m.t === 'connect' && m.id === s.id) {
      if (s.conn || Date.now() < s.hiddenUntil) return post({ t: 'reject', conn: m.conn, reason: s.conn ? 'busy' : 'gone' });
      s.conn = m.conn;
      s.subscribed = false;
      s.frameBytes = Math.max(MIN_FRAME_BYTES, Math.min(myFrameBytes, m.frameBytes));
      s.outbox.reset();
      s.outbox.setFrameBytes(s.frameBytes);
      s.lastHeard = s.lastSent = Date.now();
      s.received = { frames: 0, bytes: 0 };
      const conn = m.conn;
      s.reader = new FrameReader({
        onMessage: (ch, data) => {
          if (ch === 'control') {
            const c = readControl(data);
            if (c && 'k' in c) return;
            if (c && 'bye' in c) return drop(s, 'closed', false);
          }
          emit(s, { type: 'message', ch, data });
        },
        onBroken: (why) => s.conn === conn && drop(s, `broken: ${why}`, true),
      });
      // As on iOS: the central's frame size is known (`maximumUpdateValueLength`) once it subscribes.
      const info = (mtu: number) => JSON.stringify({ v: BLE_INFO_VERSION, app: opts.appVersion ?? '1.3.0', mtu, code: s.name.slice(2) });
      post({ t: 'accept', conn: m.conn, info: info(0), infoSubscribed: info(s.frameBytes), frameBytes: s.frameBytes });
      return;
    }
    if (!('conn' in m) || m.conn !== s.conn) return;
    if (m.t === 'sub') {
      s.subscribed = true;
      emit(s, { type: 'connected', mtu: s.frameBytes });
    } else if (m.t === 'down') {
      s.lastHeard = Date.now();
      s.received.frames++;
      s.received.bytes += m.frame.length;
      s.reader?.push(m.frame);
    } else if (m.t === 'disc' && m.from === 'central') drop(s, 'closed', false);
  };

  const tick = (s: Serving) => {
    const now = Date.now();
    if (!s.conn) {
      if (state === 'poweredOn' && !paused && now >= s.hiddenUntil) post({ t: 'ad', id: s.id, name: s.name, services: [STACKS_GAME_SERVICE] });
      return;
    }
    if (now - s.lastHeard > SILENCE_MS) return drop(s, 'silent', true);
    if (!s.subscribed) return;
    if (now - s.lastSent >= KEEPALIVE_MS && !s.outbox.pending) s.outbox.push('control', JSON.stringify({ k: 1 }));
  };

  const pump = (s: Serving) => {
    if (!s.conn || !s.subscribed) return;
    for (let i = 0; i < perInterval; i++) {
      const frame = s.outbox.next();
      if (!frame) break;
      s.lastSent = Date.now();
      post({ t: 'up', conn: s.conn, frame });
    }
  };

  const stop = () => {
    const s = serving;
    if (!s) return;
    if (s.conn && s.subscribed) {
      // Say goodbye first, straight onto the air.
      for (const frame of [...drain(s.outbox), ...drainAfter(s, JSON.stringify({ bye: true }))]) post({ t: 'up', conn: s.conn, frame });
    }
    drop(s, 'stopped', true);
    for (const t of s.timers) clearInterval(t);
    post({ t: 'gone', id: s.id });
    serving = null;
    unlisten?.();
    unlisten = null;
  };

  const handlers: FakeHandlers = {
    'ble.status': () => ({ state: authorization === 'allowed' ? state : 'unauthorized', authorization }),
    'ble.requestPermission': () => {
      if (authorization === 'notDetermined') authorization = 'allowed';
      return { permission: authorization === 'allowed' ? 'granted' : 'denied' };
    },
    'ble.serve': ({ name, channel }, ctx) => {
      // As the app: no serving without Bluetooth permission (the page shows bluetooth_denied).
      if (authorization !== 'allowed') throw new NativeError('forbidden', 'Bluetooth permission is not granted');
      stop();
      const s: Serving = {
        channel: typeof channel === 'string' && BLE_CHANNEL.test(channel) ? channel : `ble-${next++}`,
        name,
        id: randomId(),
        ctx,
        conn: null,
        subscribed: false,
        frameBytes: myFrameBytes,
        outbox: new Outbox(myFrameBytes),
        reader: null,
        lastSent: 0,
        lastHeard: 0,
        received: { frames: 0, bytes: 0 },
        timers: [],
        hiddenUntil: 0,
      };
      serving = s;
      unlisten = opts.radio.listen(onRadio);
      s.timers.push(setInterval(() => pump(s), intervalMs));
      s.timers.push(setInterval(() => tick(s), Math.min(AD_EVERY_MS, KEEPALIVE_MS / 2)));
      s.timers.push(
        setInterval(() => {
          if (s.conn && s.subscribed)
            emit(s, { type: 'stats', mtu: s.frameBytes, sentFrames: s.outbox.sentFrames, sentBytes: s.outbox.sentBytes, receivedFrames: s.received.frames, receivedBytes: s.received.bytes, dropped: s.outbox.dropped });
        }, 1000),
      );
      // The state goes in the answer: the page listens to the channel only once it has it.
      queueMicrotask(() => tick(s));
      return { channel: s.channel, state };
    },
    'ble.send': ({ channel, ch, data }) => {
      const s = serving;
      // The page doesn't run in the background, so nothing it sends arrives then.
      if (!s || s.channel !== channel || !s.conn || paused) return { queued: false };
      if (ch === 'state') s.outbox.setState(data);
      else if (!s.outbox.push(ch, data)) {
        drop(s, 'backed up', true);
        return { queued: false };
      }
      return { queued: true };
    },
    'ble.stop': ({ channel }) => {
      if (serving?.channel === channel) stop();
      return {};
    },
  };

  return {
    handlers,
    /** The app went to the background (the page stops; the app tells the desktop). */
    pause() {
      if (paused) return;
      if (serving?.conn) serving.outbox.push('control', JSON.stringify({ pause: true }));
      paused = true;
    },
    /** Back in the foreground. */
    unpause() {
      if (!paused) return;
      paused = false;
      const s = serving;
      const waiting = held;
      held = [];
      if (s && waiting.length) s.ctx.emit(s.channel, { events: waiting } satisfies BleBatch);
      if (s?.conn) s.outbox.push('control', JSON.stringify({ pause: false }));
    },
    /** Walk away: the link drops (both ends notice) and the phone can't be reached for `ms`. */
    outOfRange(ms: number) {
      const s = serving;
      if (!s) return;
      s.hiddenUntil = Date.now() + ms;
      drop(s, 'out of range', true);
    },
    powerOff() {
      state = 'poweredOff';
      if (serving) {
        drop(serving, 'bluetooth off', true);
        emit(serving, { type: 'state', state });
      }
    },
    powerOn() {
      state = 'poweredOn';
      if (serving) emit(serving, { type: 'state', state });
    },
    deny() {
      authorization = 'denied';
    },
    /** The person allowed Bluetooth (in Settings, say). */
    allow() {
      authorization = 'allowed';
    },
    get connected() {
      return !!serving?.subscribed;
    },
    get serving() {
      return serving ? { name: serving.name, channel: serving.channel } : null;
    },
    close: stop,
  };
}

function drain(outbox: Outbox): Uint8Array[] {
  const frames: Uint8Array[] = [];
  for (let f = outbox.next(); f; f = outbox.next()) frames.push(f);
  return frames;
}

function drainAfter(s: Serving, control: string): Uint8Array[] {
  s.outbox.push('control', control);
  return drain(s.outbox);
}

// --- the desktop: a pretend navigator.bluetooth ---------------------------------------------------

type Listener = (ev: { target: unknown }) => void;

class Events {
  private readonly listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, fn: Listener): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(fn);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  protected dispatch(type: string, target: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ target });
  }
}

const domError = (name: string, message: string) => Object.assign(new Error(message), { name });

export interface FakeBluetoothOptions {
  radio: FakeRadio;
  /** The largest frame this desktop takes (header included). Default 244 (an ATT MTU of 247). */
  frameBytes?: number;
  /** Frames the desktop may write per connection interval. Default 4 per 15 ms. */
  framesPerInterval?: number;
  intervalMs?: number;
  /** The chooser: pick one of the phones on offer, or null to cancel. Default: the first. */
  choose?: (devices: { id: string; name: string }[]) => string | null | Promise<string | null>;
  /** Whether there is an adapter (`getAvailability`). Default true. */
  available?: boolean;
  /** Whether `gatt.maxWriteWithoutResponseSize` exists (Chrome 160+). Default true. */
  knowsWriteSize?: boolean;
}

interface RequestFilter {
  services?: (string | number)[];
  name?: string;
  namePrefix?: string;
}

class FakeCharacteristic extends Events {
  value: DataView | null = null;
  constructor(
    readonly uuid: string,
    private readonly gatt: FakeGattServer,
  ) {
    super();
  }
  async readValue(): Promise<DataView> {
    const link = this.gatt.requireConnected();
    const info = this.gatt.subscribed ? link.infoSubscribed : link.info;
    if (this.uuid !== BLE_INFO_CHARACTERISTIC) throw domError('NotSupportedError', 'Not readable');
    const bytes = encodeText(info);
    this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return this.value;
  }
  async startNotifications(): Promise<FakeCharacteristic> {
    const c = this.gatt.requireConnected();
    if (this.uuid !== BLE_UP_CHARACTERISTIC) throw domError('NotSupportedError', 'Does not notify');
    this.gatt.subscribe(this, c.conn);
    return this;
  }
  async writeValueWithoutResponse(value: BufferSource | Uint8Array): Promise<void> {
    const c = this.gatt.requireConnected();
    if (this.uuid !== BLE_DOWN_CHARACTERISTIC) throw domError('NotSupportedError', 'Not writable');
    const frame = value instanceof Uint8Array ? value.slice() : new Uint8Array(ArrayBuffer.isView(value) ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) : value.slice(0));
    if (frame.length > c.frameBytes) throw domError('NotSupportedError', 'Longer than the link takes');
    await this.gatt.paced();
    this.gatt.requireConnected();
    this.gatt.radio.post({ t: 'down', conn: c.conn, frame });
  }
  /** @internal */
  notify(frame: Uint8Array): void {
    this.value = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    this.dispatch('characteristicvaluechanged', this);
  }
}

class FakeService {
  private readonly chars = new Map<string, FakeCharacteristic>();
  readonly uuid = STACKS_GAME_SERVICE;
  constructor(private readonly gatt: FakeGattServer) {}
  async getCharacteristic(uuid: string): Promise<FakeCharacteristic> {
    this.gatt.requireConnected();
    if (![BLE_INFO_CHARACTERISTIC, BLE_UP_CHARACTERISTIC, BLE_DOWN_CHARACTERISTIC].includes(uuid)) throw domError('NotFoundError', `No characteristic ${uuid}`);
    let c = this.chars.get(uuid);
    if (!c) this.chars.set(uuid, (c = new FakeCharacteristic(uuid, this.gatt)));
    return c;
  }
}

class FakeGattServer {
  connected = false;
  maxWriteWithoutResponseSize: number | undefined;
  private link: { conn: string; info: string; infoSubscribed: string; frameBytes: number } | null = null;
  private service: FakeService | null = null;
  private subscriber: FakeCharacteristic | null = null;
  private writeAt = 0;
  private unlisten: (() => void) | null = null;

  constructor(
    readonly device: FakeDevice,
    readonly radio: FakeRadio,
    private readonly bt: FakeBluetoothState,
  ) {}

  requireConnected() {
    if (!this.connected || !this.link) throw domError('NetworkError', 'GATT Server is disconnected');
    return this.link;
  }

  async connect(): Promise<FakeGattServer> {
    if (this.connected) return this;
    await this.bt.seen(this.device.id, 3000);
    const conn = randomId();
    const accepted = await new Promise<{ info: string; infoSubscribed: string; frameBytes: number }>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(domError('NetworkError', 'Connection attempt failed'));
      }, 2000);
      const off = this.radio.listen((m) => {
        if (!('conn' in m) || m.conn !== conn) return;
        if (m.t === 'accept') {
          clearTimeout(timer);
          off();
          resolve({ info: m.info, infoSubscribed: m.infoSubscribed, frameBytes: m.frameBytes });
        } else if (m.t === 'reject') {
          clearTimeout(timer);
          off();
          reject(domError('NetworkError', `Connection refused (${m.reason})`));
        }
      });
      this.radio.post({ t: 'connect', id: this.device.id, conn, frameBytes: this.bt.frameBytes });
    });
    this.link = { conn, ...accepted };
    this.maxWriteWithoutResponseSize = this.bt.knowsWriteSize ? accepted.frameBytes : undefined;
    this.connected = true;
    this.unlisten = this.radio.listen((m) => {
      if (!('conn' in m) || m.conn !== conn) return;
      if (m.t === 'up') this.subscriber?.notify(m.frame);
      else if (m.t === 'disc' && m.from === 'peripheral') this.lost();
    });
    return this;
  }

  disconnect(): void {
    if (!this.connected || !this.link) return;
    this.radio.post({ t: 'disc', conn: this.link.conn, from: 'central' });
    this.lost();
  }

  private lost(): void {
    if (!this.connected) return;
    this.connected = false;
    this.link = null;
    this.subscriber = null;
    this.service = null;
    this.unlisten?.();
    this.unlisten = null;
    this.device.disconnected();
  }

  async getPrimaryService(uuid: string): Promise<FakeService> {
    this.requireConnected();
    if (uuid !== STACKS_GAME_SERVICE) throw domError('NotFoundError', `No service ${uuid}`);
    return (this.service ??= new FakeService(this));
  }

  /** @internal */
  /** @internal Whether `up` is subscribed (the phone then knows this desktop's frame size). */
  get subscribed(): boolean {
    return this.subscriber !== null;
  }

  subscribe(c: FakeCharacteristic, conn: string): void {
    this.subscriber = c;
    this.radio.post({ t: 'sub', conn });
  }

  /** @internal Writes go out at the link's pace. */
  async paced(): Promise<void> {
    const gap = this.bt.intervalMs / this.bt.framesPerInterval;
    const now = Date.now();
    this.writeAt = Math.max(now, this.writeAt + gap);
    const wait = this.writeAt - now;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

class FakeDevice extends Events {
  readonly gatt: FakeGattServer;
  constructor(
    readonly id: string,
    readonly name: string,
    radio: FakeRadio,
    bt: FakeBluetoothState,
  ) {
    super();
    this.gatt = new FakeGattServer(this, radio, bt);
  }
  /** @internal */
  disconnected(): void {
    this.dispatch('gattserverdisconnected', this);
  }
}

interface FakeBluetoothState {
  frameBytes: number;
  knowsWriteSize: boolean;
  intervalMs: number;
  framesPerInterval: number;
  seen(id: string, waitMs: number): Promise<void>;
}

/**
 * A pretend `navigator.bluetooth` for the desktop end, reaching `fakeBle` phones on the same radio.
 * `requestDevice` waits up to 1.5 s for a matching phone (a chooser scanning), then picks one.
 */
export function fakeBluetooth(opts: FakeBluetoothOptions) {
  const ads = new Map<string, { name: string; services: string[]; at: number }>();
  const waiters = new Set<() => void>();
  const unlisten = opts.radio.listen((m) => {
    if (m.t === 'ad') {
      ads.set(m.id, { name: m.name, services: m.services, at: Date.now() });
      for (const w of [...waiters]) w();
    } else if (m.t === 'gone') ads.delete(m.id);
  });
  const fresh = (id: string) => {
    const ad = ads.get(id);
    return !!ad && Date.now() - ad.at < AD_FRESH_MS;
  };
  const waitFor = (test: () => boolean, ms: number) =>
    new Promise<boolean>((resolve) => {
      if (test()) return resolve(true);
      const timer = setTimeout(() => {
        waiters.delete(check);
        resolve(test());
      }, ms);
      const check = () => {
        if (!test()) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve(true);
      };
      waiters.add(check);
    });
  const state: FakeBluetoothState = {
    frameBytes: Math.max(MIN_FRAME_BYTES, Math.min(MAX_FRAME_BYTES, opts.frameBytes ?? 244)),
    knowsWriteSize: opts.knowsWriteSize ?? true,
    intervalMs: opts.intervalMs ?? 15,
    framesPerInterval: opts.framesPerInterval ?? 4,
    async seen(id, waitMs) {
      if (!(await waitFor(() => fresh(id), waitMs))) throw domError('NetworkError', 'Bluetooth Device is no longer in range');
    },
  };
  const devices = new Map<string, FakeDevice>();
  const matches = (filters: RequestFilter[]) => (id: string) => {
    const ad = ads.get(id);
    if (!ad || !fresh(id)) return false;
    return filters.some(
      (f) =>
        (!f.services || f.services.every((s) => ad.services.includes(String(s).toLowerCase()))) &&
        (f.name === undefined || ad.name === f.name) &&
        (f.namePrefix === undefined || ad.name.startsWith(f.namePrefix)),
    );
  };
  return {
    async getAvailability() {
      return opts.available ?? true;
    },
    async requestDevice(options: { filters?: RequestFilter[]; acceptAllDevices?: boolean; optionalServices?: unknown[] }) {
      const filters = options.acceptAllDevices ? [{}] : (options.filters ?? []);
      if (!filters.length) throw new TypeError('requestDevice needs filters or acceptAllDevices');
      const ok = matches(filters);
      await waitFor(() => [...ads.keys()].some(ok), 1500);
      const offered = [...ads.entries()].filter(([id]) => ok(id)).map(([id, ad]) => ({ id, name: ad.name }));
      const picked = opts.choose ? await opts.choose(offered) : (offered[0]?.id ?? null);
      const ad = picked ? offered.find((d) => d.id === picked) : undefined;
      if (!ad) throw domError('NotFoundError', 'User cancelled the requestDevice() chooser.');
      let device = devices.get(ad.id);
      if (!device) devices.set(ad.id, (device = new FakeDevice(ad.id, ad.name, opts.radio, state)));
      return device;
    },
    /** Phones advertising now (what a chooser would list). */
    get nearby() {
      return [...ads.entries()].filter(([id]) => fresh(id)).map(([id, ad]) => ({ id, name: ad.name }));
    },
    close() {
      unlisten();
      for (const d of devices.values()) d.gatt.disconnect();
    },
  };
}

export type FakeBluetooth = ReturnType<typeof fakeBluetooth>;
