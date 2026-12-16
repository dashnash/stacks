/**
 * Bluetooth phones for a room hosted in this tab (#177): the desktop is the BLE central, through Web
 * Bluetooth (Chrome and Edge on macOS and Windows); each phone runs the DashyHQ app as a peripheral.
 * `addPhone()` opens the browser's chooser (it must be called from a click), connects, and hands
 * the link to a `LocalLinkHost`, which seats the phone through `RoomServer.admit`. A phone that drops
 * is reconnected without a click for 20 s (the seat's grace); after that, `addPhone()` again.
 *
 * Browser-safe and DOM-free: `bluetooth` is anything shaped like `navigator.bluetooth` (the real one,
 * or `fakeBluetooth` from `@stacks/native` in the demo and tests).
 */
import {
  BLE_DOWN_CHARACTERISTIC,
  BLE_INFO_CHARACTERISTIC,
  BLE_INFO_VERSION,
  BLE_UP_CHARACTERISTIC,
  bleName,
  MAX_FRAME_BYTES,
  MIN_FRAME_BYTES,
  readInfo,
  STACKS_GAME_SERVICE,
} from '@stacks/native';
import { REJOIN_GRACE_MS, type GamePlayer } from './game';
import { LocalLinkHost, type LocalLinkStats, type LocalLinkStatus } from './local-link';
import type { RoomServer } from './room-server';

/** The parts of Web Bluetooth this uses (structural, so no DOM typings are needed). */
export interface BluetoothLike {
  getAvailability?(): Promise<boolean>;
  requestDevice(options: { filters: { services?: string[]; namePrefix?: string }[]; optionalServices?: string[] }): Promise<BluetoothDeviceLike>;
}
export interface BluetoothDeviceLike {
  id: string;
  name?: string | null;
  gatt?: BluetoothGattLike;
  addEventListener(type: 'gattserverdisconnected', fn: () => void): void;
  removeEventListener(type: 'gattserverdisconnected', fn: () => void): void;
}
export interface BluetoothGattLike {
  connected: boolean;
  /** Chrome 160+: the largest write without response (feature-detect it). */
  maxWriteWithoutResponseSize?: number;
  connect(): Promise<BluetoothGattLike>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<BluetoothCharacteristicLike> }>;
}
export interface BluetoothCharacteristicLike {
  value?: DataView | null;
  readValue(): Promise<DataView>;
  startNotifications(): Promise<unknown>;
  writeValueWithoutResponse(value: Uint8Array): Promise<void>;
  addEventListener(type: 'characteristicvaluechanged', fn: (ev: { target: unknown }) => void): void;
  removeEventListener(type: 'characteristicvaluechanged', fn: (ev: { target: unknown }) => void): void;
}

/** Whether this browser can add phones: `no-api` (Safari, Firefox, Linux without the flag, http), `no-adapter`. */
export type BleSupport = 'ok' | 'no-api' | 'no-adapter';

const defaultBluetooth = (): BluetoothLike | undefined => (globalThis as { navigator?: { bluetooth?: BluetoothLike } }).navigator?.bluetooth;

/** Can this page add Bluetooth phones? (`getAvailability` says whether there is an adapter, not whether it is on.) */
export async function bleSupport(bluetooth: BluetoothLike | undefined = defaultBluetooth()): Promise<BleSupport> {
  if (!bluetooth || typeof bluetooth.requestDevice !== 'function') return 'no-api';
  try {
    if (bluetooth.getAvailability && !(await bluetooth.getAvailability())) return 'no-adapter';
  } catch {
    // can't tell: let the chooser say
  }
  return 'ok';
}

/** One phone, as the host page shows it. */
export interface LocalPhone {
  /** The browser's id for the device (stable within this page). */
  id: string;
  /** What the chooser showed. */
  name: string;
  /**
   * `connecting` (connected, not seated yet), `live`, `paused` (the app is in the background),
   * `away` (dropped; reconnecting for 20 s), `lost` (gave up reconnecting: add it again),
   * `refused` (see `refusal`), `closed`.
   */
  status: LocalLinkStatus | 'lost';
  /** `ticket`, `full`, `seats`, `ended`, `busy`, `link` (the link is too slow), `error`, `forged`. */
  refusal: string | null;
  player: GamePlayer | null;
  stats: LocalLinkStats;
}

export interface BleHostOptions {
  server: Pick<RoomServer, 'admit' | 'forgetLink'>;
  /** The room's code: the chooser lists only phones advertising it. */
  roomCode: string;
  /** Default `navigator.bluetooth`. */
  bluetooth?: BluetoothLike;
  /** Snapshots per second to each phone. Default 15. */
  snapshotHz?: number;
  /** How long to keep reconnecting a dropped phone without a click. Default 20 s (the seat's grace). */
  reconnectMs?: number;
  log?: (message: string, detail?: unknown) => void;
}

const TICK_MS = 250;
/** A connect (or opening the link) that hasn't finished by then has failed. */
const CONNECT_TIMEOUT_MS = 10_000;

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(Object.assign(new Error('Bluetooth connection timed out'), { name: 'NetworkError' }));
    }, ms);
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

class Phone {
  readonly link: LocalLinkHost;
  lost = false;
  private gatt: BluetoothGattLike | null = null;
  private down: BluetoothCharacteristicLike | null = null;
  private writing = false;
  /** Opening (subscribe, then maybe read info again): no writes yet, GATT operations go one at a time. */
  private opening = false;
  private connecting = false;
  private closed = false;
  private droppedAt: number | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private unlistenUp: (() => void) | null = null;
  private attempts = 0;
  /** One per connection opened: Chrome hands back the same objects on reconnect, so they can't tell. */
  private generation = 0;
  /** The attempt that set `opening`. */
  private openingBy = 0;
  private readonly onDisconnect = () => this.disconnected();

  constructor(
    readonly device: BluetoothDeviceLike,
    private readonly host: BleHost,
    private readonly opts: BleHostOptions,
  ) {
    this.link = new LocalLinkHost({
      admit: (hello, link) => opts.server.admit(hello, link),
      forget: (seat, link) => opts.server.forgetLink(seat, link),
      ...(opts.snapshotHz !== undefined ? { snapshotHz: opts.snapshotHz } : {}),
      onChange: () => {
        if (this.link?.status === 'live') {
          this.lost = false;
          this.droppedAt = null;
        }
        host.changed();
      },
      onReady: () => void this.pump(),
      log: (m, d) => this.log(m, d),
    });
    device.addEventListener('gattserverdisconnected', this.onDisconnect);
  }

  get view(): LocalPhone {
    return {
      id: this.device.id,
      name: this.device.name ?? 'Phone',
      status: this.lost ? 'lost' : this.link.status,
      refusal: this.link.refusal,
      player: this.link.player,
      stats: this.link.stats,
    };
  }

  /** Connect, read `info`, subscribe, and attach the link. Throws when it can't. */
  async connect(): Promise<void> {
    if (this.connecting || this.closed) return;
    this.connecting = true;
    try {
      const gatt = this.device.gatt;
      if (!gatt) throw new Error('This device has no GATT server');
      // CoreBluetooth may never answer a connect to a phone out of range: give up after a while.
      const server = await withTimeout(gatt.connect(), CONNECT_TIMEOUT_MS, () => gatt.disconnect());
      // Connected, but not a game phone (or it went meanwhile): don't keep the connection.
      try {
        await withTimeout(this.open(server), CONNECT_TIMEOUT_MS, () => {
          // The attempt runs on in the background: mark it stale now, so a late reply changes nothing.
          this.attempts++;
          server.disconnect();
        });
      } catch (err) {
        server.disconnect();
        throw err;
      }
    } finally {
      this.connecting = false;
    }
  }

  private async open(server: BluetoothGattLike): Promise<void> {
    // An attempt that timed out runs on: once a newer one has started, it changes nothing.
    const attempt = ++this.attempts;
    const stale = () => attempt !== this.attempts || this.closed;
    const gone = () => new Error('A newer connect took over');
    const service = await server.getPrimaryService(STACKS_GAME_SERVICE);
    if (stale()) throw gone();
    const [infoChar, up, down] = await Promise.all([
      service.getCharacteristic(BLE_INFO_CHARACTERISTIC),
      service.getCharacteristic(BLE_UP_CHARACTERISTIC),
      service.getCharacteristic(BLE_DOWN_CHARACTERISTIC),
    ]);
    if (stale()) throw gone();
    const readInfoNow = async () => {
      const raw = await infoChar.readValue();
      return readInfo(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
    };
    const info = await readInfoNow();
    // Nothing below may touch the phone's state for an attempt that a newer one replaced.
    if (stale()) throw gone();
    if (!info) throw new Error('Not a Stacks game phone');
    // Reconnects go straight to the device, past the chooser's name filter: it must still be serving
    // this room (not another room since), in this version of `info`.
    if (info.v !== BLE_INFO_VERSION || info.code.toUpperCase() !== this.opts.roomCode.toUpperCase()) throw new Error('That phone is not in this room now');
    // The frame size: what Chrome says it can write (160+), else what the phone says it can notify
    // (the ATT MTU is the same both ways). The phone only knows that once we subscribe (it answers
    // 0 before): until then, the smallest frame, and the real size after subscribing.
    // Chrome's figure can still be the default MTU's 20 just after connecting: under the floor it
    // counts as not known yet (learnt again after subscribing).
    const write = server.maxWriteWithoutResponseSize;
    const known = [write !== undefined && write >= MIN_FRAME_BYTES ? write : undefined, info.mtu > 0 ? info.mtu : undefined].filter((n): n is number => typeof n === 'number' && n > 0);
    const limit = known.length ? Math.min(MAX_FRAME_BYTES, ...known) : MIN_FRAME_BYTES;
    if (limit < MIN_FRAME_BYTES) {
      this.link.refuse('link');
      server.disconnect();
      this.host.changed();
      return;
    }
    this.gatt = server;
    this.generation++;
    this.down = down;
    // Chrome gives back the same server and characteristic objects on reconnect: one listener at a time.
    this.unlistenUp?.();
    const onValue = (ev: { target: unknown }) => {
      const v = (ev.target as BluetoothCharacteristicLike).value;
      if (v) this.link.onFrame(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)));
    };
    up.addEventListener('characteristicvaluechanged', onValue);
    this.unlistenUp = () => up.removeEventListener('characteristicvaluechanged', onValue);
    this.opening = true;
    this.openingBy = attempt;
    // Chrome has one GATT server per device: a phone closed and added again shares it, so only
    // the phone that owns the device now may hang up.
    this.link.attach(limit, () => this.owns() && server.disconnect());
    try {
      await this.subscribe(up, server, known.length > 0, readInfoNow, stale);
    } finally {
      // Whoever set it clears it, stale or not (a stuck flag would hold every frame back).
      if (this.openingBy === attempt) this.opening = false;
    }
    if (stale()) throw gone();
    this.link.heardNow();
    // Dropped while subscribing: fail, so the reconnect that `disconnected` started (and found this
    // connect running) is tried again. A link refused as too small is done.
    if (this.gatt !== server) {
      if (this.link.status === 'refused') return;
      throw new Error('The phone dropped while connecting');
    }
    // The grace clock starts again only once the phone is seated again (onChange, below): a phone
    // that connects but can't say hello (app in the background) is still within the same grace.
    // Whatever came meanwhile goes now, a refusal too (the phone should hear why).
    void this.pump();
    this.host.changed();
  }

  private async subscribe(up: BluetoothCharacteristicLike, server: BluetoothGattLike, sized: boolean, readInfoNow: () => Promise<ReturnType<typeof readInfo>>, stale: () => boolean): Promise<void> {
    // Subscribing is what tells the phone a desktop is here: it says hello next.
    await up.startNotifications();
    if (!sized && !stale()) {
      const after = await readInfoNow().catch(() => null);
      if (stale()) return;
      if (after && after.mtu > 0 && after.mtu < MIN_FRAME_BYTES) {
        // Too small a link for the game (an ATT MTU under 67): say so rather than fail every write.
        // Detached first: a hello that comes before the hang-up can't seat it.
        this.link.refuse('link');
        server.disconnect();
        this.host.changed();
        return;
      }
      // Both sides know the exchanged MTU by now: the phone's figure, and Chrome's (160+) again.
      const write = server.maxWriteWithoutResponseSize;
      const sizes = [after && after.mtu > 0 ? after.mtu : undefined, write !== undefined && write >= MIN_FRAME_BYTES ? write : undefined].filter((n): n is number => n !== undefined);
      if (sizes.length) this.link.setFrameBytes(Math.min(MAX_FRAME_BYTES, ...sizes));
    }
  }

  /** Send queued frames one at a time (Chrome wants GATT operations serialized). */
  private async pump(): Promise<void> {
    if (this.writing || this.opening) return;
    this.writing = true;
    const began = this.generation;
    try {
      // A reconnect meanwhile (opening, or a new generation) has its own pump after it opens.
      const mine = () => !!this.down && !this.opening && this.generation === began;
      for (let frame = mine() ? this.link.nextFrame() : null; frame; frame = mine() ? this.link.nextFrame() : null) {
        const down = this.down!;
        const gatt = this.gatt;
        const gen = began;
        try {
          await down.writeValueWithoutResponse(frame);
        } catch (err) {
          this.log('write failed', err);
          // Only if it is still this connection: a reconnect meanwhile has its own.
          if (this.generation === gen) {
            gatt?.disconnect();
            this.disconnected();
          }
          break;
        }
      }
    } finally {
      this.writing = false;
    }
    // A reconnect while the last write hung found us busy: its frames go now.
    if (this.down && this.generation !== began) void this.pump();
  }

  tick(): void {
    // Opening (subscribing, reading info) can take a while: the phone can't talk yet, so no silence.
    if (this.opening) return;
    this.link.tick();
  }

  private disconnected(): void {
    if (!this.gatt && this.droppedAt !== null) return;
    this.gatt = null;
    this.down = null;
    this.unlistenUp?.();
    this.unlistenUp = null;
    this.link.detach('disconnected');
    if (this.closed || this.link.status === 'refused' || this.link.status === 'closed') return;
    this.droppedAt ??= Date.now();
    this.scheduleReconnect(500);
  }

  private scheduleReconnect(delay: number): void {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      if (this.closed || this.gatt) return;
      if (Date.now() - (this.droppedAt ?? Date.now()) > (this.opts.reconnectMs ?? REJOIN_GRACE_MS)) {
        this.lost = true;
        this.host.changed();
        return;
      }
      this.connect().catch((err) => {
        this.log('reconnect failed', err);
        this.scheduleReconnect(Math.min(2000, delay * 2));
      });
    }, delay);
  }

  /** Whether this is (still) the host's phone for its device. */
  private owns(): boolean {
    return this.host.phoneFor(this.device.id) === this;
  }

  /** Connected (or connecting) right now: picking it again in the chooser changes nothing. */
  get active(): boolean {
    return this.connecting || (this.gatt !== null && !this.lost);
  }

  /** Picked again but couldn't connect: keep trying by itself, as before the pick. */
  retryLater(): void {
    if (this.closed) return;
    this.droppedAt ??= Date.now();
    this.scheduleReconnect(500);
  }

  /** Picked again in the chooser after it was lost: start over. */
  revive(): void {
    // Picked again on purpose: a fresh start for reconnecting (the seat's own grace is the room's,
    // kept by GameHost, and isn't extended by this).
    this.lost = false;
    this.droppedAt = null;
    clearTimeout(this.retry);
  }

  close(): void {
    if (this.closed) return;
    clearTimeout(this.retry);
    this.link.close();
    this.closed = true;
    this.device.removeEventListener('gattserverdisconnected', this.onDisconnect);
    // The link flushes ("game over", "bye") and then closes the connection itself; this is the
    // backstop, after its 500 ms flush window.
    setTimeout(() => this.owns() && this.gatt?.disconnect(), 1500);
  }

  /** Replaced by a new Phone for the same device (Chrome shares its GATT objects): let go of them now. */
  release(): void {
    this.close();
    this.unlistenUp?.();
    this.unlistenUp = null;
    this.down = null;
    this.gatt = null;
    this.link.detach('replaced');
  }

  private log(message: string, detail?: unknown): void {
    this.opts.log?.(`[phone ${this.device.name ?? this.device.id}] ${message}`, detail);
  }
}

/** The Bluetooth phones of one room hosted in this tab. */
export class BleHost {
  private readonly phonesById = new Map<string, Phone>();
  private readonly listeners = new Set<() => void>();
  private readonly timer: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(private readonly opts: BleHostOptions) {
    this.timer = setInterval(() => {
      for (const p of this.phonesById.values()) p.tick();
    }, TICK_MS);
  }

  get phones(): LocalPhone[] {
    return [...this.phonesById.values()].map((p) => p.view);
  }

  /** Called on every change (status, seat, stats). Returns the unsubscribe. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  /**
   * Open the chooser for a phone advertising this room, connect and seat it. Call it from a click.
   * Null when the person cancelled the chooser; throws when the browser can't, or the connection fails.
   */
  async addPhone(): Promise<LocalPhone | null> {
    if (this.closed) throw new Error('This room is over');
    const bluetooth = this.opts.bluetooth ?? defaultBluetooth();
    if (!bluetooth) throw new Error('This browser has no Web Bluetooth (use Chrome or Edge on a Mac or Windows)');
    let device: BluetoothDeviceLike;
    try {
      device = await bluetooth.requestDevice({ filters: [{ services: [STACKS_GAME_SERVICE], namePrefix: bleName(this.opts.roomCode) }], optionalServices: [STACKS_GAME_SERVICE] });
    } catch (err) {
      if ((err as Error)?.name === 'NotFoundError') return null;
      throw err;
    }
    // The room may have ended while the chooser was open.
    if (this.closed) return null;
    let phone = this.phonesById.get(device.id);
    // Already here and connected: picking it again must not disturb its seat.
    if (phone?.active) return phone.view;
    if (phone && (phone.link.status === 'refused' || phone.link.status === 'closed')) {
      phone.release();
      this.phonesById.delete(device.id);
      phone = undefined;
    }
    const added = !phone;
    if (!phone) {
      phone = new Phone(device, this, this.opts);
      this.phonesById.set(device.id, phone);
    } else phone.revive();
    this.changed();
    try {
      await phone.connect();
    } catch (err) {
      // A phone that never connected isn't listed (one that had, stays: it may come back).
      if (added && this.phonesById.get(device.id) === phone) {
        phone.close();
        this.phonesById.delete(device.id);
        this.changed();
      } else if (!added) phone.retryLater();
      throw err;
    }
    return phone.view;
  }

  /** Let every phone go (the room is over, or the page is leaving). */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    for (const p of this.phonesById.values()) p.close();
    this.changed();
  }

  /** @internal */
  phoneFor(deviceId: string): Phone | undefined {
    return this.phonesById.get(deviceId);
  }

  /** @internal */
  changed(): void {
    for (const fn of [...this.listeners]) fn();
  }
}
