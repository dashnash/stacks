/**
 * @stacks/native: what a page can ask of the Stacks iOS app (DashyHQ), with web fallbacks so the
 * same code works in Safari, in tests and in demo mode. The wire format is native/protocol/v1.json.
 */

import {
  clampHz,
  hasWebMotion,
  MOTION_SENSORS,
  requestWebMotionPermission,
  startWebMotion,
  type MotionBatch,
  type MotionGlobal,
  type MotionSensor,
} from './motion';
import type { CameraLocateArgs, CameraLocateResult } from './camera';
import { bodyArgs, type BodyBatch, type BodyFrame, type BodyStartArgs, type BodyStartResult, type BodyStats } from './body';
import { BLE_NAME, type BleChannel } from './ble-wire';
import type { BleAuthorization, BleBatch, BleServeEvent, BleState } from './ble';

export * from './motion';
export * from './camera';
export * from './body';
export * from './ble-wire';
export * from './ble';

/** The protocol this package speaks (native/protocol/v1.json). */
export const PROTOCOL = 1;

export type NativeErrorCode = 'unsupported' | 'forbidden' | 'cancelled' | 'failed';

export type Reply<T> = { ok: true; result: T } | { ok: false; error: { code: NativeErrorCode; message: string } };

/** What the app injects as `window.stacksNative` at document start. */
export interface NativeHost {
  protocol: number;
  platform: string;
  /** The app's version, e.g. "1.0.0". */
  version: string;
  /** The calls this app version understands. */
  calls: string[];
  call(name: string, args: Record<string, unknown>): Promise<Reply<unknown>>;
  /** Streams (motion batches): subscribe to a channel a call returned; returns an unsubscribe. */
  listen?(channel: string, fn: (payload: unknown) => void): () => void;
}

export class NativeError extends Error {
  constructor(
    public readonly code: NativeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'NativeError';
  }
}

/** The calls and their shapes (see native/protocol/v1.json). */
export interface Calls {
  /** `commit`: the git commit CI built the app from ("" for a local build; absent in older apps). */
  'app.info': { args: Record<string, never>; result: { version: string; build: string; commit?: string; platform: string; protocol: number } };
  'auth.google': { args: Record<string, never>; result: { credential: string } };
  /** Portal only: Apple's identity token, and the name Apple shared (first sign-in only, else ""). */
  'auth.apple': { args: Record<string, never>; result: { credential: string; name: string } };
  'auth.signedOut': { args: Record<string, never>; result: Record<string, never> };
  share: { args: ShareData; result: { completed: boolean } };
  /**
   * What the app's own Share button shares on this page: `page` is `location.href` when set (the
   * setting lapses once the URL changes); `hidden` takes the button away. Use `native.setPageShare`.
   */
  'share.page': { args: PageShareArgs; result: Record<string, never> };
  /** Portal only: may this device show notifications, and its platform device id (null until registered). */
  'push.status': { args: Record<string, never>; result: { permission: PushPermission; deviceId: string | null } };
  /** Portal only: asks for permission (once) and returns the APNs token to register with `POST /devices`. */
  'push.register': { args: Record<string, never>; result: PushRegistration };
  /** Portal only: the app keeps the device id and secret `POST /devices` returned (Keychain). */
  'push.saveDevice': { args: { id: string; secret: string }; result: Record<string, never> };
  /** Portal only: the app icon's number. */
  'badge.set': { args: { count: number }; result: Record<string, never> };
  /** Apps that declare `motion`: CoreMotion batches on `channel` (use `native.motion.start`). */
  'motion.start': { args: { hz: number; sensors?: MotionSensor[] }; result: { channel: string; hz: number } };
  'motion.stop': { args: { channel: string }; result: Record<string, never> };
  /** Apps that declare `camera` (sensitive): find codes with the back camera (use `native.camera.locate`). */
  'camera.locate': { args: CameraLocateArgs; result: CameraLocateResult };
  /** Apps that declare `body` (sensitive): camera access for tracking (use `native.body`). */
  'body.requestPermission': { args: Record<string, never>; result: { permission: 'granted' | 'denied' } };
  /** Apps that declare `body`: joints (and an outline) on `channel`, never a picture (use `native.body.start`). */
  'body.start': { args: BodyStartArgs; result: BodyStartResult };
  'body.stop': { args: { channel: string }; result: Record<string, never> };
  /** Apps that declare `bluetooth`: the radio's state and the app's permission. Never prompts. */
  'ble.status': { args: Record<string, never>; result: { state: BleState; authorization: BleAuthorization } };
  /** Apps that declare `bluetooth`: shows iOS's prompt the first time (call it from a tap). */
  'ble.requestPermission': { args: Record<string, never>; result: { permission: 'granted' | 'denied' } };
  /** Apps that declare `bluetooth`: advertise the game service as `name` and stream link events on `channel` (use `native.ble.serve`). */
  'ble.serve': { args: { name: string; channel?: string }; result: { channel: string; state?: BleState } };
  /** Send one whole message on the link `channel` serves: `state` replaces a waiting one, `event` and `control` queue in order. */
  'ble.send': { args: { channel: string; ch: BleChannel; data: string }; result: { queued: boolean } };
  'ble.stop': { args: { channel: string }; result: Record<string, never> };
  /** Apps that declare `haptics`. */
  'haptics.impact': { args: { style: ImpactStyle }; result: Record<string, never> };
  'haptics.notification': { args: { type: NotificationType }; result: Record<string, never> };
  'haptics.pattern': { args: { events: HapticEvent[] }; result: Record<string, never> };
  /** Apps that declare `screen`. All undone when the page goes away. */
  'screen.lockOrientation': { args: { orientation: Orientation }; result: Record<string, never> };
  'screen.immersive': { args: { on: boolean }; result: Record<string, never> };
  'screen.keepAwake': { args: { on: boolean }; result: Record<string, never> };
}

export type ImpactStyle = 'light' | 'medium' | 'heavy' | 'soft' | 'rigid';
export type NotificationType = 'success' | 'warning' | 'error';
export type Orientation = 'portrait' | 'landscape' | 'any';
/** Seconds and 0-1. With `duration` it's a continuous buzz, without it a tap. */
export interface HapticEvent {
  t: number;
  intensity: number;
  sharpness: number;
  duration?: number;
}
export const MAX_PATTERN_EVENTS = 32;
export const MAX_PATTERN_SECONDS = 5;

export type MotionSource = 'native' | 'web' | 'none';

export interface MotionOptions {
  /** Samples a second, 10-100 (default 60). The web gives what the browser gives, up to this. */
  hz?: number;
  sensors?: MotionSensor[];
  /** `auto` (default): the app's CoreMotion when it has it, else the browser's motion events. */
  source?: 'auto' | 'native' | 'web';
  /** The stream couldn't start (`unsupported`, `forbidden`, ...). */
  onError?: (err: NativeError) => void;
}

/** Stops the stream; also says where it comes from and, once started, at what rate. */
export interface MotionStop {
  (): void;
  readonly source: MotionSource;
  /** Resolves with the rate the source runs at; rejects (and calls `onError`) when it can't start. */
  readonly ready: Promise<{ hz: number }>;
}

export interface BodyOptions extends BodyStartArgs {
  /** About once a second: rates, drops, latency, thermal state and the degrade level. */
  onStats?: (stats: BodyStats) => void;
  /** It couldn't start, or it stopped: `cancelled` (the person pressed Stop) or `failed`. */
  onError?: (err: NativeError) => void;
}

export interface BleServeOptions {
  /** The advertised name: `bleName(roomCode)`, e.g. `DQK7RM`. */
  name: string;
  /** Link events, in order: the radio's state, a desktop connecting or going, whole messages, stats. */
  onEvent(event: BleServeEvent): void;
}

/** A served game link (`native.ble.serve`): one per page. */
export interface BleServer {
  /** Queue one whole message (the app frames and paces it). Dropped quietly once stopped. */
  send(ch: BleChannel, data: string): void;
  /** Say goodbye to the desktop, disconnect and stop advertising. */
  stop(): void;
  /** Resolves once advertising; rejects with `unsupported`, `forbidden` or `failed`. */
  readonly ready: Promise<void>;
}

/** Stops body tracking; also says where it comes from and, once started, what it runs at. */
export interface BodyStop {
  (): void;
  /** `native` in an app with body tracking; `none` elsewhere (there is no web fallback). */
  readonly source: 'native' | 'none';
  /** Resolves once the camera runs; rejects (and calls `onError`) when it can't start. */
  readonly ready: Promise<Omit<BodyStartResult, 'channel'>>;
}

export type PushPermission = 'granted' | 'denied' | 'notDetermined';

export interface PushRegistration {
  /** APNs device token, hex. */
  token: string;
  /** `sandbox` for builds run from Xcode, `production` for TestFlight and the App Store. */
  env: 'sandbox' | 'production';
  bundleId: string;
  deviceName: string;
}

export interface ShareData {
  url?: string;
  text?: string;
  title?: string;
}

/** What the app's Share button shares on the current page (`setPageShare`). */
export interface PageShareTarget {
  /** Absolute https URL (default: the page's own URL). */
  url?: string;
  /** Default: the page's title. */
  title?: string;
  text?: string;
  /** Take the Share button away on this page. */
  hidden?: boolean;
}

export interface PageShareArgs extends PageShareTarget {
  /** The page this applies to (`location.href` when it was set). */
  page: string;
}

type Global = MotionGlobal & {
  stacksNative?: NativeHost;
  location?: { href: string };
  navigator?: Navigator & { vibrate?: (p: number | number[]) => boolean; wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } };
  screen?: { orientation?: { lock?: (o: string) => Promise<void>; unlock?: () => void } };
};

export interface Native {
  /** True inside the app (any version that speaks this protocol). */
  readonly available: boolean;
  readonly platform: string | null;
  readonly version: string | null;
  /** Does this app version understand `name`? (The app may still refuse it here: `forbidden`.) */
  has(name: keyof Calls | string): boolean;
  call<K extends keyof Calls>(name: K, args?: Calls[K]['args']): Promise<Calls[K]['result']>;
  /** The system share sheet; in a browser, `navigator.share`. */
  share(data: ShareData): Promise<{ completed: boolean }>;
  /** Is there a share sheet here: the app, or a browser with `navigator.share` (not most desktops)? */
  readonly canShare: boolean;
  /**
   * Change what the app's own Share button shares on this page, or hide it (`{ hidden: true }`);
   * `null` goes back to the default (the page's URL and title). Lapses when the URL changes.
   * Nothing happens outside the app or in an app version without the button.
   */
  setPageShare(target: PageShareTarget | null): Promise<void>;
  motion: {
    /** Where `start` would read from: the app (`native`), the browser (`web`) or nowhere. */
    readonly source: MotionSource;
    start(opts: MotionOptions, onBatch: (batch: MotionBatch) => void): MotionStop;
    /**
     * Ask before `start` (call it from a tap), with the same `source` you will start with. The
     * app's own sensors never ask (`granted`); the browser's do (iOS Safari, and inside the app
     * when you pass `source: 'web'`). `auto` (default) asks for whichever `start` would use.
     */
    requestPermission(opts?: { source?: 'auto' | 'native' | 'web' }): Promise<'granted' | 'denied' | 'unsupported'>;
  };
  camera: {
    /** Can this app version find codes with the camera? (False in a browser and in older apps.) */
    readonly available: boolean;
    /**
     * Find `codes` with the back camera: the app shows its own camera view and answers with each
     * code's direction from the phone once they all hold steady. Start motion first (the answer's
     * attitude is the stream's). Throws `unsupported` (a browser or an older app), `forbidden`
     * (not declared, or camera access off), `cancelled` (Cancel) or `failed` (timed out).
     */
    locate(args: CameraLocateArgs): Promise<CameraLocateResult>;
  };
  body: {
    /** Can this app version track a body? (False in a browser and in apps before 1.2.0.) */
    readonly available: boolean;
    /** Camera access for tracking: iOS asks the first time. `unsupported` where there is no tracking. */
    requestPermission(): Promise<'granted' | 'denied' | 'unsupported'>;
    /**
     * Track the person in front of the front camera: `onFrame` gets each frame's joints (and
     * outline). The app shows its own camera view; the page never sees a picture. One stream per page.
     */
    start(opts: BodyOptions, onFrame: (frame: BodyFrame) => void): BodyStop;
  };
  /** A Bluetooth game link to a nearby desktop (#177): the app is the peripheral. App only, 1.3.0+. */
  ble: {
    /** Can this app version serve a game link? (False in a browser and in apps before 1.3.0.) */
    readonly available: boolean;
    /** The radio and the permission, without prompting; `unsupported` where there is no link. */
    status(): Promise<{ state: BleState | 'unavailable'; authorization: BleAuthorization }>;
    /** iOS asks the first time. `unsupported` where there is no link. */
    requestPermission(): Promise<'granted' | 'denied' | 'unsupported'>;
    /** Advertise and serve one game link; `ready` rejects with `unsupported` outside a new enough app. */
    serve(opts: BleServeOptions): BleServer;
  };
  /** Felt in the app; `navigator.vibrate` where the browser has it; otherwise nothing (never throws for lack of support). */
  haptics: {
    impact(style?: ImpactStyle): Promise<void>;
    notification(type: NotificationType): Promise<void>;
    pattern(events: HapticEvent[]): Promise<void>;
  };
  screen: {
    /** In a browser, `screen.orientation.lock` (most phones' browsers refuse: `unsupported`). */
    lockOrientation(orientation: Orientation): Promise<void>;
    /** App only (`unsupported` in a browser). */
    immersive(on: boolean): Promise<void>;
    /** In a browser, the Screen Wake Lock API. */
    keepAwake(on: boolean): Promise<void>;
  };
}

const asNativeError = (err: unknown) => (err instanceof NativeError ? err : new NativeError('failed', (err as Error)?.message ?? String(err)));

const host = (g: Global): NativeHost | null => {
  const h = g.stacksNative;
  return h && typeof h.call === 'function' && h.protocol === PROTOCOL ? h : null;
};

/** The bridge for this page (or for a given global, in tests). */
export function getNative(g: Global = globalThis as Global): Native {
  const h = () => host(g);
  const native: Native = {
    get available() {
      return !!h();
    },
    get platform() {
      return h()?.platform ?? null;
    },
    get version() {
      return h()?.version ?? null;
    },
    has: (name) => !!h()?.calls.includes(name),
    async call(name, args) {
      const bridge = h();
      if (!bridge || !bridge.calls.includes(name)) throw new NativeError('unsupported', `"${name}" needs the Stacks app`);
      let reply: Reply<unknown>;
      try {
        reply = await bridge.call(name, (args ?? {}) as Record<string, unknown>);
      } catch (err) {
        throw new NativeError('failed', (err as Error)?.message ?? String(err));
      }
      if (!reply || typeof reply !== 'object' || !('ok' in reply)) throw new NativeError('failed', `"${name}" gave no answer`);
      if (!reply.ok) throw new NativeError(reply.error.code, reply.error.message);
      return reply.result as never;
    },
    async share(data) {
      if (native.has('share')) return native.call('share', data);
      const nav = g.navigator;
      if (!nav?.share) throw new NativeError('unsupported', 'Sharing is not available here');
      try {
        await nav.share(data);
        return { completed: true };
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return { completed: false };
        throw new NativeError('failed', (err as Error)?.message ?? String(err));
      }
    },
    get canShare() {
      return native.has('share') || typeof g.navigator?.share === 'function';
    },
    async setPageShare(target) {
      if (!native.has('share.page')) return;
      const page = g.location?.href;
      if (!page) return;
      const args: PageShareArgs = { page };
      if (target) {
        if (target.url !== undefined) args.url = target.url;
        if (target.title !== undefined) args.title = target.title;
        if (target.text !== undefined) args.text = target.text;
        if (target.hidden) args.hidden = true;
      }
      await native.call('share.page', args);
    },
    motion: {
      get source(): MotionSource {
        const b = h();
        if (b && b.calls.includes('motion.start') && typeof b.listen === 'function') return 'native';
        return hasWebMotion(g) ? 'web' : 'none';
      },
      start(opts, onBatch) {
        const hz = clampHz(opts.hz);
        const sensors = opts.sensors?.length ? opts.sensors : [...MOTION_SENSORS];
        const want = opts.source ?? 'auto';
        const auto = native.motion.source;
        const source: MotionSource = want === 'auto' ? auto : want === 'native' ? (auto === 'native' ? 'native' : 'none') : hasWebMotion(g) ? 'web' : 'none';
        let stopped = false;
        let undo = () => {};
        let ready: Promise<{ hz: number }>;
        if (source === 'web') {
          undo = startWebMotion(g, hz, sensors, onBatch);
          ready = Promise.resolve({ hz });
        } else if (source === 'native') {
          ready = (async () => {
            const started = await native.call('motion.start', { hz, sensors });
            if (stopped) {
              void native.call('motion.stop', { channel: started.channel }).catch(() => {});
              return { hz: started.hz };
            }
            const unlisten = h()!.listen!(started.channel, (p) => onBatch(p as MotionBatch));
            undo = () => {
              unlisten();
              void native.call('motion.stop', { channel: started.channel }).catch(() => {});
            };
            return { hz: started.hz };
          })();
        } else {
          ready = Promise.reject(new NativeError('unsupported', 'No motion sensors here'));
        }
        ready = ready.catch((err) => {
          const e = asNativeError(err);
          opts.onError?.(e);
          throw e;
        });
        ready.catch(() => {}); // the caller may never look
        const stop = () => {
          if (stopped) return;
          stopped = true;
          undo();
        };
        return Object.assign(stop, { source, ready }) as MotionStop;
      },
      async requestPermission(opts = {}) {
        const want = opts.source ?? 'auto';
        const auto = native.motion.source;
        if (want === 'native') return auto === 'native' ? 'granted' : 'unsupported';
        if (want === 'auto' && auto === 'native') return 'granted';
        return requestWebMotionPermission(g);
      },
    },
    camera: {
      get available() {
        return native.has('camera.locate');
      },
      async locate(args) {
        if (!native.has('camera.locate')) throw new NativeError('unsupported', 'Finding codes with the camera needs a newer Stacks app');
        return native.call('camera.locate', args);
      },
    },
    body: {
      get available() {
        const b = h();
        return !!b && b.calls.includes('body.start') && typeof b.listen === 'function';
      },
      async requestPermission() {
        if (!native.body.available) return 'unsupported';
        return (await native.call('body.requestPermission', {})).permission;
      },
      start(opts, onFrame) {
        const { onStats, onError, ...rest } = opts;
        const args = bodyArgs(rest);
        const source = native.body.available ? 'native' : 'none';
        let stopped = false;
        let undo = () => {};
        let ready: Promise<Omit<BodyStartResult, 'channel'>>;
        if (source === 'native') {
          ready = (async () => {
            const { channel, ...started } = await native.call('body.start', args);
            if (stopped) {
              void native.call('body.stop', { channel }).catch(() => {});
              return started;
            }
            const unlisten = h()!.listen!(channel, (p) => {
              if (stopped) return;
              const batch = p as BodyBatch;
              for (const f of batch.frames ?? []) onFrame(f);
              if (batch.stats) onStats?.(batch.stats);
              if (batch.end) {
                stopped = true;
                unlisten();
                onError?.(new NativeError(batch.end.code, batch.end.message));
              }
            });
            undo = () => {
              unlisten();
              void native.call('body.stop', { channel }).catch(() => {});
            };
            return started;
          })();
        } else {
          ready = Promise.reject(new NativeError('unsupported', 'Body tracking needs the DashyHQ app (1.2.0 or newer)'));
        }
        ready = ready.catch((err) => {
          const e = asNativeError(err);
          onError?.(e);
          throw e;
        });
        ready.catch(() => {}); // the caller may never look
        const stop = () => {
          if (stopped) return;
          stopped = true;
          undo();
        };
        return Object.assign(stop, { source, ready }) as BodyStop;
      },
    },
    ble: {
      get available() {
        const b = h();
        // 1.3.0 too: a build between the SDK and the shell's handlers lists the calls but can't serve.
        return !!b && b.calls.includes('ble.serve') && typeof b.listen === 'function' && versionAtLeast(b.version, BLE_MIN_APP_VERSION);
      },
      async status() {
        if (!native.ble.available) return { state: 'unavailable', authorization: 'denied' };
        try {
          return await native.call('ble.status', {});
        } catch (err) {
          if (err instanceof NativeError && err.code === 'unsupported') return { state: 'unavailable', authorization: 'denied' };
          throw err;
        }
      },
      async requestPermission() {
        if (!native.ble.available) return 'unsupported';
        try {
          return (await native.call('ble.requestPermission', {})).permission;
        } catch (err) {
          if (err instanceof NativeError && err.code === 'unsupported') return 'unsupported';
          throw err;
        }
      },
      serve(opts) {
        let stopped = false;
        let channel: string | null = null;
        let unlisten = () => {};
        const ready = (async () => {
          if (!native.ble.available) throw new NativeError('unsupported', 'A Bluetooth link needs the DashyHQ app (1.3.0 or newer)');
          if (!BLE_NAME.test(opts.name)) throw new NativeError('failed', `"${opts.name}" is not a game link name (DQ and a room code)`);
          // Listen before asking: the app may report the link (a desktop connecting) before its answer arrives.
          const mine = `ble-${Math.random().toString(36).slice(2, 12)}`;
          // Sends go to it at once too: the page may answer `connected` (hello) before the reply.
          channel = mine;
          let sawState = false;
          unlisten = h()!.listen!(mine, (p) => {
            if (stopped) return;
            for (const e of (p as BleBatch).events ?? []) {
              if (e.type === 'state') sawState = true;
              opts.onEvent(e);
            }
          });
          let started: { channel: string; state?: BleState };
          try {
            started = await native.call('ble.serve', { name: opts.name, channel: mine });
          } catch (err) {
            unlisten();
            channel = null;
            throw err;
          }
          if (stopped) {
            void native.call('ble.stop', { channel: started.channel }).catch(() => {});
            return;
          }
          channel = started.channel;
          if (started.channel !== mine) {
            // An app that names its own channel.
            unlisten();
            unlisten = h()!.listen!(started.channel, (p) => {
              if (stopped) return;
              for (const e of (p as BleBatch).events ?? []) opts.onEvent(e);
            });
          }
          // The radio's state when serving began, unless a newer one already came on the channel.
          if (started.state && !sawState) opts.onEvent({ type: 'state', state: started.state });
        })();
        ready.catch(() => {}); // the caller may never look
        return {
          ready,
          send(ch, data) {
            if (stopped || !channel) return;
            void native.call('ble.send', { channel, ch, data }).catch(() => {});
          },
          stop() {
            if (stopped) return;
            stopped = true;
            unlisten();
            if (channel) void native.call('ble.stop', { channel }).catch(() => {});
          },
        };
      },
    },
    haptics: {
      async impact(style = 'medium') {
        if (native.has('haptics.impact')) return void (await native.call('haptics.impact', { style }));
        g.navigator?.vibrate?.(style === 'light' || style === 'soft' ? 10 : style === 'heavy' || style === 'rigid' ? 40 : 20);
      },
      async notification(type) {
        if (native.has('haptics.notification')) return void (await native.call('haptics.notification', { type }));
        g.navigator?.vibrate?.(type === 'success' ? [20, 60, 20] : type === 'warning' ? [40, 80, 40] : [60, 60, 60, 60, 60]);
      },
      async pattern(events) {
        if (events.length > MAX_PATTERN_EVENTS) throw new NativeError('failed', `At most ${MAX_PATTERN_EVENTS} events in a pattern`);
        if (events.some((e) => e.t + (e.duration ?? 0) > MAX_PATTERN_SECONDS)) throw new NativeError('failed', `A pattern lasts at most ${MAX_PATTERN_SECONDS} s`);
        if (native.has('haptics.pattern')) return void (await native.call('haptics.pattern', { events }));
        const vibrate = g.navigator?.vibrate;
        if (!vibrate || !events.length) return;
        // On and off times, in ms, from the events' starts and lengths.
        const steps: number[] = [];
        let at = 0;
        for (const e of [...events].sort((a, b) => a.t - b.t)) {
          const start = Math.round(e.t * 1000);
          if (steps.length) steps.push(Math.max(0, start - at));
          const len = Math.max(10, Math.round((e.duration ?? 0.02) * 1000 * Math.max(0.2, e.intensity)));
          steps.push(len);
          at = start + len;
        }
        vibrate.call(g.navigator, steps);
      },
    },
    screen: {
      async lockOrientation(orientation) {
        if (native.has('screen.lockOrientation')) return void (await native.call('screen.lockOrientation', { orientation }));
        const o = g.screen?.orientation;
        try {
          if (orientation === 'any') return void o?.unlock?.();
          if (!o?.lock) throw new Error('no lock');
          await o.lock(orientation);
        } catch {
          throw new NativeError('unsupported', 'This browser cannot lock the orientation');
        }
      },
      async immersive(on) {
        if (native.has('screen.immersive')) return void (await native.call('screen.immersive', { on }));
        throw new NativeError('unsupported', 'Immersive mode needs the Stacks app');
      },
      async keepAwake(on) {
        if (native.has('screen.keepAwake')) return void (await native.call('screen.keepAwake', { on }));
        if (!on) {
          await wakeLocks.get(g)?.release().catch(() => {});
          wakeLocks.delete(g);
          return;
        }
        const wl = g.navigator?.wakeLock;
        if (!wl) throw new NativeError('unsupported', 'This browser cannot keep the screen awake');
        try {
          wakeLocks.set(g, await wl.request('screen'));
        } catch (err) {
          throw new NativeError('failed', (err as Error)?.message ?? String(err));
        }
      },
    },
  };
  return native;
}

const wakeLocks = new WeakMap<object, { release(): Promise<void> }>();

/** The bridge for this page. */
export const native: Native = getNative();

/** Is version `a` at least `b`? ("1.2.0" vs "1.10.0" compare as numbers.) */
/** The first app version with Bluetooth game links (#177). */
export const BLE_MIN_APP_VERSION = '1.3.0';

export function versionAtLeast(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0;
  }
  return true;
}

/** What a fake handler can do besides answering: push events to a channel (like the app's motion batches). */
export interface FakeContext {
  emit(channel: string, payload: unknown): void;
}

export type FakeHandlers = { [K in keyof Calls]?: (args: Calls[K]['args'], ctx: FakeContext) => Calls[K]['result'] | Promise<Calls[K]['result']> };

/** Handlers that say yes to every haptics and screen call (for demos), recording nothing. */
export const fakeGameKit = (): FakeHandlers => ({
  'haptics.impact': () => ({}),
  'haptics.notification': () => ({}),
  'haptics.pattern': () => ({}),
  'screen.lockOrientation': () => ({}),
  'screen.immersive': () => ({}),
  'screen.keepAwake': () => ({}),
});

/**
 * A pretend app, for tests and demos: installs `stacksNative` on `g` (default the page), answering
 * with `handlers`. A handler that throws a `NativeError` answers with that error. Returns the host
 * and a log of calls; `remove()` takes it away again.
 */
export function installFakeNative(handlers: FakeHandlers, g: Global = globalThis as Global, opts: { version?: string } = {}) {
  const log: { name: string; args: unknown }[] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const ctx: FakeContext = {
    emit(channel, payload) {
      for (const fn of [...(listeners.get(channel) ?? [])]) fn(payload);
    },
  };
  const fake: NativeHost = {
    protocol: PROTOCOL,
    platform: 'fake',
    version: opts.version ?? '1.0.0',
    calls: Object.keys(handlers),
    async call(name, args) {
      log.push({ name, args });
      const handler = (handlers as Record<string, ((a: unknown, c: FakeContext) => unknown) | undefined>)[name];
      if (!handler) return { ok: false, error: { code: 'unsupported', message: `No ${name}` } };
      try {
        return { ok: true, result: await handler(args, ctx) };
      } catch (err) {
        if (err instanceof NativeError) return { ok: false, error: { code: err.code, message: err.message } };
        return { ok: false, error: { code: 'failed', message: (err as Error)?.message ?? String(err) } };
      }
    },
  };
  fake.listen = (channel, fn) => {
    const set = listeners.get(channel) ?? new Set();
    set.add(fn);
    listeners.set(channel, set);
    return () => void set.delete(fn);
  };
  g.stacksNative = fake;
  return { host: fake, log, emit: ctx.emit, remove: () => void delete g.stacksNative };
}
