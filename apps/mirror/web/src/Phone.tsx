/**
 * The phone (device `phone`): joins the room, asks for the camera, runs `native.body` with the
 * desktop's settings, and sends one packed frame per camera frame, stamped with its capture time on
 * the room server's clock. It reports its state, so the desktop can explain what's wrong.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { native, type BodyFrame, type BodyStats, type NativeError } from '@stacks/native';
import { useGameRoom } from '@stacks/web';
import { DEVICE, OUTLINE_POINTS, type ClientEvent, type Opts, type PhoneInput, type PhoneSnapshot, type ReportedStatus, type ServerEvent, type Snapshot } from '../../game/protocol';
import { pack } from '../../game/wire';
import { now, useRoomClock } from './useRoomClock';

/** What the phone says for each state (the desktop has its own words, `screenSays`). */
export function phoneSays(status: ReportedStatus | null, message?: string): string | null {
  switch (status) {
    case 'unsupported':
      return 'Mirror needs the DashyHQ app on an iPhone. Open this link in DashyHQ.';
    case 'old':
      return 'This DashyHQ is too old for body tracking. Update DashyHQ (1.2.0 or newer).';
    case 'denied':
      return 'Camera access is off. Turn on Camera for DashyHQ in Settings, then Start again.';
    case 'forbidden':
      return `DashyHQ didn't let Mirror track you${message ? ` (“${message}”)` : ''}.`;
    case 'stopped':
      return 'Stopped. Start again when you are ready.';
    case 'failed':
      return `The camera is in use or failed${message ? `: ${message}` : ''}.`;
    default:
      return null;
  }
}

/** A `NativeError` from `native.body`, as a status. */
export function statusOf(e: { code?: string; message?: string }): ReportedStatus {
  if (e.code === 'unsupported') return native.available ? 'old' : 'unsupported';
  if (e.code === 'forbidden') return /camera/i.test(e.message ?? '') ? 'denied' : 'forbidden';
  if (e.code === 'cancelled') return 'stopped';
  return 'failed';
}

const quiet = (p: Promise<unknown>) => void p.catch(() => {});

export function Phone({ roomId }: { roomId: string }) {
  const [status, setStatus] = useState<ReportedStatus | null>(null);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [notYours, setNotYours] = useState(false);
  const [allowed, setAllowed] = useState(false);
  /** The settings to run with (from the snapshot) and a local "Start again" count. */
  const [key, setKey] = useState<{ opts: Opts; run: number } | null>(null);
  const [local, setLocal] = useState(0);
  const [copied, setCopied] = useState(false);
  const seq = useRef(0);
  const recent = useRef<number[]>([]);
  const app = useRef<string | undefined>(undefined);
  const statusRef = useRef<{ status: ReportedStatus | null; message?: string }>({ status: null });
  const onPongRef = useRef<(p: { c: number; s: number }) => void>(() => {});
  const leaveRef = useRef<() => Promise<void>>(async () => {});
  /** Stops the running stream (and ignores anything it says after). */
  const streamStop = useRef<(() => void) | null>(null);

  const room = useGameRoom<Snapshot, PhoneInput, ClientEvent | ServerEvent>(notYours ? null : roomId, {
    device: DEVICE.phone,
    onState: (s) => {
      if ('refused' in s) return;
      const snap = s as PhoneSnapshot;
      setKey((k) => (k && k.run === snap.run && k.opts.mode === snap.opts.mode && k.opts.outline === snap.opts.outline && k.opts.preview === snap.opts.preview ? k : { opts: snap.opts, run: snap.run }));
    },
    onEvent: (e) => {
      const ev = e as ServerEvent;
      if ('pong' in ev) onPongRef.current(ev.pong);
      else if ('notYours' in ev) {
        setNotYours(true);
        void leaveRef.current();
      }
    },
  });
  leaveRef.current = room.leave;
  const live = room.status === 'live';
  const { sendEvent, sendInput } = room;
  const send = useRef(sendEvent);
  send.current = sendEvent;
  const input = useRef(sendInput);
  input.current = sendInput;
  const { clock, onPong } = useRoomClock(live, sendEvent);
  onPongRef.current = onPong;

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

  // Can this phone track at all? Then ask for the camera.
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
        app.current = (await native.call('app.info')).version;
      } catch {
        app.current = undefined;
      }
      if (!cancelled) setAllowed(true);
    })();
    return () => {
      cancelled = true;
    };
    // `local`: Start again asks once more (after camera access was off).
  }, [live, allowed, report, local]);

  // Track with the room's settings; again whenever they change or someone asks to start again.
  const runKey = key ? `${key.opts.mode}|${key.opts.outline}|${key.opts.preview}|${key.run}|${local}` : null;
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    if (!live || !allowed || !key || !runKey) return;
    // Stopped or failed: wait for a new request (a settings change, Start again).
    const st = statusRef.current.status;
    if ((st === 'stopped' || st === 'failed' || st === 'forbidden' || st === 'denied') && lastKey.current === runKey) return;
    lastKey.current = runKey;
    let settled = false;
    const fail = (e: NativeError | { code?: string; message?: string }) => {
      if (settled) return;
      settled = true;
      const st2 = statusOf(e);
      report(st2, st2 === 'failed' || st2 === 'forbidden' ? e.message : undefined);
    };
    report('starting');
    quiet(native.screen.keepAwake(true));
    quiet(native.screen.lockOrientation('portrait'));
    const stop = native.body.start(
      {
        mode: key.opts.mode,
        outline: key.opts.outline,
        outlinePoints: OUTLINE_POINTS,
        preview: key.opts.preview,
        onStats: (s: BodyStats) => {
          const t = now();
          recent.current = recent.current.filter((x) => t - x <= 1000);
          send.current({ stats: { ...s, page: recent.current.length, bound: clock.bound, rtt: clock.rtt, ...(app.current ? { app: app.current } : {}) } });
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
  }, [live, allowed, key, runKey, report, clock]);

  useEffect(
    () => () => {
      quiet(native.screen.keepAwake(false));
      quiet(native.screen.lockOrientation('any'));
    },
    [],
  );

  const stopNow = () => {
    streamStop.current?.();
    report('stopped');
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const says = notYours ? "This is someone else's Mirror. Start your own on a desktop." : phoneSays(status, message);
  const canRestart = status === 'stopped' || status === 'failed' || status === 'denied' || status === 'forbidden';
  return (
    <section className="phone" aria-label="Phone" data-phone={status ?? 'none'}>
      <p className={`chip${live ? ' ok' : ''}`}>{live ? `Live · ${room.rttMs ?? '-'} ms` : room.status === 'ended' ? 'Room ended' : room.status === 'offline' ? `Offline${room.error ? ` (${room.error})` : ''}` : 'Connecting…'}</p>
      {status === 'live' || status === 'paused' ? (
        <>
          <h2>{status === 'paused' ? 'Paused' : 'Tracking'}</h2>
          <p className="muted">{key?.opts.mode === 'full' ? 'Full body: step back until your feet show.' : 'Upper body: sit back until both hands show.'} Your screen draws you.</p>
          <button type="button" onClick={stopNow}>
            Stop
          </button>
        </>
      ) : status === 'starting' ? (
        <h2>Starting the camera…</h2>
      ) : null}
      {says && (
        <p role="alert" className="ask">
          {says}
        </p>
      )}
      {status === 'unsupported' && (
        <button type="button" onClick={() => void copyLink()}>
          {copied ? 'Link copied' : 'Copy the link'}
        </button>
      )}
      {canRestart && (
        <button
          type="button"
          className="primary"
          onClick={() => {
            setLocal((n) => n + 1);
          }}
        >
          Start again
        </button>
      )}
    </section>
  );
}
