/**
 * The pages' side of a body room, as React hooks (ported from Mirror's `web/src/useRoomClock.ts` and
 * `Phone.tsx`). `useRoomClock` keeps a page's clock against the room server's; `useBodyPhone` is
 * the whole phone page without its markup: it asks for the camera, runs `native.body` with the
 * desktop's settings, sends one packed frame per camera frame stamped with its capture time on the
 * server's clock, and reports its state so the desktop can explain what's wrong.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { native, type BodyFrame, type BodyStats, type NativeError } from '@stacks/native';
import { ClockSync, PING_EVERY_MS, PING_FAST } from './clock';
import { phoneSays, statusOf, type BodyOpts, type PhoneStats, type ReportedStatus } from './phone';
import { OUTLINE_POINTS, pack, type PhoneInput } from './wire';

export { COPIED_MS, CopyRunLog, copyText, downloadHref, type CopyRunLogProps, type CopyState } from './copy';

export const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Events the pages send (both ping; the phone reports its status and stats). */
export type PageEvent = { ping: number } | { status: ReportedStatus; message?: string } | { stats: PhoneStats };

/**
 * This page's clock against the room server's: pings five times 200 ms apart once live, then once a
 * second. Pass the server's pongs to `onPong`.
 */
export function useRoomClock(live: boolean, sendEvent: (e: { ping: number }) => boolean) {
  const clock = useRef(new ClockSync()).current;
  const send = useRef(sendEvent);
  send.current = sendEvent;
  useEffect(() => {
    if (!live) return;
    let n = 0;
    let id: ReturnType<typeof setTimeout>;
    const ping = () => {
      send.current({ ping: now() });
      n++;
      id = setTimeout(ping, n < PING_FAST.count ? PING_FAST.everyMs : PING_EVERY_MS);
    };
    ping();
    return () => clearTimeout(id);
  }, [live]);
  const onPong = useCallback((p: { c: number; s: number }) => clock.add(p.c, p.s, now()), [clock]);
  return { clock, onPong };
}

export interface BodyPhoneOptions {
  /** The app's name, for the words ("Open this link in DashyHQ"…). */
  app: string;
  /** The room is live (`useGameRoom(…).status === 'live'`). */
  live: boolean;
  sendEvent: (e: PageEvent) => boolean;
  sendInput: (input: PhoneInput) => void;
  /** The settings to run with, from the phone's snapshot; `run` goes up when the desktop asks to start again. */
  settings: { opts: BodyOpts; run: number } | null;
  /**
   * The app's line under the framing guide in the phone's own preview (≤ 120 characters). It is
   * read when tracking (re)starts: changing it doesn't restart the camera.
   */
  prompt?: string;
}

export interface BodyPhone {
  status: ReportedStatus | null;
  message: string | undefined;
  /** What to tell the person (null while all is well). */
  says: string | null;
  /** After Stop or an error: "Start again" can be offered. */
  canRestart: boolean;
  stop(): void;
  startAgain(): void;
  /** The page's clock against the server's, and where its pongs go. */
  clock: ClockSync;
  onPong(p: { c: number; s: number }): void;
}

const quiet = (p: Promise<unknown>) => void p.catch(() => {});
const STOPPED: readonly (ReportedStatus | null)[] = ['stopped', 'failed', 'forbidden', 'denied'];

export function useBodyPhone(o: BodyPhoneOptions): BodyPhone {
  const { app, live, settings, prompt } = o;
  const [status, setStatus] = useState<ReportedStatus | null>(null);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [allowed, setAllowed] = useState(false);
  const [local, setLocal] = useState(0);
  const seq = useRef(0);
  const recent = useRef<number[]>([]);
  const appVersion = useRef<string | undefined>(undefined);
  const statusRef = useRef<{ status: ReportedStatus | null; message?: string }>({ status: null });
  const send = useRef(o.sendEvent);
  send.current = o.sendEvent;
  const input = useRef(o.sendInput);
  input.current = o.sendInput;
  /** Stops the running stream (and ignores anything it says after). */
  const streamStop = useRef<(() => void) | null>(null);
  const { clock, onPong } = useRoomClock(live, (e) => send.current(e));

  const report = useCallback((st: ReportedStatus, msg?: string) => {
    statusRef.current = { status: st, message: msg };
    setStatus(st);
    setMessage(msg);
    send.current(msg ? { status: st, message: msg } : { status: st });
  }, []);

  // Tell the room again after a reconnect (a new seat starts over).
  useEffect(() => {
    const { status: st, message: msg } = statusRef.current;
    if (live && st) send.current(msg ? { status: st, message: msg } : { status: st });
  }, [live]);

  // Can this phone track at all? Then ask for the camera. `local`: Start again asks once more.
  useEffect(() => {
    if (!live || allowed) return;
    let cancelled = false;
    void (async () => {
      if (!native.body.available) return report(native.available ? 'old' : 'unsupported');
      report('starting');
      const answer = await native.body.requestPermission().catch(() => 'denied' as const);
      if (cancelled) return;
      if (answer !== 'granted') return report('denied');
      try {
        appVersion.current = (await native.call('app.info')).version;
      } catch {
        appVersion.current = undefined;
      }
      if (!cancelled) setAllowed(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [live, allowed, report, local]);

  // Track with the room's settings; again whenever they change or someone asks to start again.
  const opts = settings?.opts;
  const runKey = settings && opts ? `${opts.mode}|${opts.outline}|${opts.preview}|${settings.run}|${local}` : null;
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const runKeyRef = useRef(runKey);
  runKeyRef.current = runKey;
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    const op = optsRef.current;
    const prompt = promptRef.current;
    if (!live || !allowed || !op || !runKey) return;
    // Stopped or failed: wait for a new request (a settings change, Start again).
    if (STOPPED.includes(statusRef.current.status) && lastKey.current === runKey) return;
    lastKey.current = runKey;
    let settled = false;
    const fail = (e: NativeError | { code?: string; message?: string }) => {
      if (settled) return;
      settled = true;
      const st = statusOf(e, native.available);
      report(st, st === 'failed' || st === 'forbidden' ? e.message : undefined);
    };
    report('starting');
    quiet(native.screen.keepAwake(true));
    quiet(native.screen.lockOrientation('portrait'));
    const stop = native.body.start(
      {
        mode: op.mode,
        outline: op.outline,
        outlinePoints: OUTLINE_POINTS,
        preview: op.preview,
        ...(prompt ? { prompt } : {}),
        onStats: (s: BodyStats) => {
          const t = now();
          recent.current = recent.current.filter((x) => t - x <= 1000);
          send.current({ stats: { ...s, page: recent.current.length, bound: clock.bound, rtt: clock.rtt, ...(appVersion.current ? { app: appVersion.current } : {}) } });
          const want: ReportedStatus = s.state === 'running' ? 'live' : 'paused';
          if (statusRef.current.status !== want && !settled) report(want);
        },
        onError: fail,
      },
      (frame: BodyFrame) => {
        const t = now();
        recent.current.push(t);
        const tc = clock.toServer(t - frame.ms);
        if (tc === null) return; // no clock yet: the first pong comes within a round trip
        // From 1, as Mirror did: a late frame 0 would count as a new stream and replace newer frames.
        input.current(pack(frame, ++seq.current, tc));
      },
    );
    stop.ready.then(
      () => {
        if (!settled) report('live');
      },
      (e: NativeError) => fail(e),
    );
    const end = () => {
      settled = true;
      stop();
      if (streamStop.current === end) streamStop.current = null;
    };
    streamStop.current = end;
    return end;
  }, [live, allowed, runKey, report, clock]);

  useEffect(
    () => () => {
      quiet(native.screen.keepAwake(false));
      quiet(native.screen.lockOrientation('any'));
    },
    [],
  );

  const stop = useCallback(() => {
    streamStop.current?.();
    // Holds even before tracking has begun: the stream waits for a new request (Start again, a setting).
    lastKey.current = runKeyRef.current;
    report('stopped');
  }, [report]);
  const startAgain = useCallback(() => setLocal((n) => n + 1), []);

  return { status, message, says: phoneSays(app, status, message), canRestart: STOPPED.includes(status), stop, startAgain, clock, onPong };
}
