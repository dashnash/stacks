/**
 * The desktop (device `screen`): shows the QR code that pairs the phone, draws the player's live
 * skeleton and outline (mirrored), holds every switch, and measures capture to draw
 * (`docs/specs/179-mirror.md`).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { native } from '@stacks/native';
import { useApi, useAsync, useGameRoom } from '@stacks/web';
import { DEVICE, type ClientEvent, type Opts, type PhoneStats, type PhoneStatus, type ScreenSnapshot, type ServerEvent, type Snapshot } from '../../game/protocol';
import { drawFigure, type Show } from './draw';
import { clock, RunLog } from './log';
import { encodeQr, qrPath } from './qr';
import { Stage } from './stage';
import { now, useRoomClock } from './useRoomClock';

/** The link the phone opens. */
export const phoneLink = (roomId: string, base = `${window.location.origin}${window.location.pathname}`) => `${base}#/phone/${encodeURIComponent(roomId)}`;

export function QrCode({ text, label, quiet = 4 }: { text: string; label: string; quiet?: number }) {
  const qr = useMemo(() => encodeQr(text), [text]);
  return (
    <svg className="qr" viewBox={`${-quiet} ${-quiet} ${qr.size + quiet * 2} ${qr.size + quiet * 2}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect x={-quiet} y={-quiet} width={qr.size + quiet * 2} height={qr.size + quiet * 2} fill="#fff" />
      <path d={qrPath(qr.modules)} fill="#000" />
    </svg>
  );
}

/** What the desktop says about the phone. */
export function screenSays(ph: PhoneStatus, msg?: string): string | null {
  switch (ph) {
    case 'none':
      return "Scan the code with your iPhone's camera and open it in DashyHQ.";
    case 'starting':
      return 'Your phone is starting the camera…';
    case 'paused':
      return 'The phone is paused (DashyHQ is in the background).';
    case 'stopped':
      return 'Stopped from the phone.';
    case 'unsupported':
      return 'Your phone opened Mirror in a browser. Open the link in the DashyHQ app instead.';
    case 'old':
      return "Your phone's DashyHQ is too old for body tracking. Update DashyHQ (1.2.0 or newer).";
    case 'denied':
      return 'Camera access is off on the phone. Turn on Camera for DashyHQ in Settings, then Start again.';
    case 'forbidden':
      return `DashyHQ didn't let Mirror track you${msg ? ` (“${msg}”)` : ''}.`;
    case 'failed':
      return `The phone's camera is in use or failed${msg ? `: ${msg}` : ''}.`;
    case 'away':
      return "Phone disconnected: reconnecting… If it doesn't come back, scan again.";
    default:
      return null;
  }
}

const fmt = (v: number | null | undefined) => (v === null || v === undefined ? '-' : `${Math.round(v)}`);
const SUMMARY_EVERY_MS = 30_000;
const FRAMING = { upper: 'Sit back until both hands show', full: 'Step back until your feet show' } as const;

interface RoomInfo {
  id: string;
  code: string;
}

export function Screen({ roomId }: { roomId: string }) {
  const api = useApi();
  const info = useAsync(() => api.get<{ room: RoomInfo }>(`/rooms/${encodeURIComponent(roomId)}`), [roomId]);
  const [view, setView] = useState<{ ph: PhoneStatus; msg?: string; opts: Opts } | null>(null);
  const [show, setShow] = useState<Show>('both');
  const [stats, setStats] = useState<PhoneStats | null>(null);
  const [notYours, setNotYours] = useState(false);
  const [copied, setCopied] = useState(false);
  const [, setTick] = useState(0);
  const snap = useRef<ScreenSnapshot | null>(null);
  const statsRef = useRef<PhoneStats | null>(null);
  const log = useRef<RunLog | null>(null);
  const onPongRef = useRef<(p: { c: number; s: number }) => void>(() => {});
  const leaveRef = useRef<() => Promise<void>>(async () => {});
  const canvas = useRef<HTMLCanvasElement>(null);
  const showRef = useRef(show);
  showRef.current = show;

  const room = useGameRoom<Snapshot, never, ClientEvent | ServerEvent>(notYours ? null : roomId, {
    device: DEVICE.screen,
    onState: (s) => {
      if ('refused' in s) return;
      const sc = s as ScreenSnapshot;
      snap.current = sc;
      setView((v) => (v && v.ph === sc.ph && v.msg === sc.msg && v.opts.mode === sc.opts.mode && v.opts.outline === sc.opts.outline && v.opts.preview === sc.opts.preview ? v : { ph: sc.ph, msg: sc.msg, opts: sc.opts }));
    },
    onEvent: (e) => {
      const ev = e as ServerEvent;
      if ('pong' in ev) onPongRef.current(ev.pong);
      else if ('stats' in ev) {
        statsRef.current = ev.stats;
        setStats(ev.stats);
        log.current?.stats(ev.stats, now());
      } else if ('notYours' in ev) {
        setNotYours(true);
        void leaveRef.current();
      }
    },
  });
  leaveRef.current = room.leave;
  const live = room.status === 'live';
  const { sendEvent } = room;
  const send = useRef(sendEvent);
  send.current = sendEvent;
  const { clock: sync, onPong } = useRoomClock(live, sendEvent);
  onPongRef.current = onPong;
  const stage = useMemo(() => new Stage(sync, () => log.current), [sync]);

  const ph = view?.ph ?? 'none';
  const opts = view?.opts;
  // The run log starts when the phone first tracks.
  if (ph === 'live' && !log.current && opts) log.current = new RunLog(opts.mode, now());

  // Draw every animation frame; the ticker keeps the numbers fresh (and the stage moving without one).
  useEffect(() => {
    let id = 0;
    const paint = () => {
      const t = now(); // the page's clock, as the run log and the ping exchange use
      stage.update(snap.current, t, statsRef.current);
      const ctx = canvas.current?.getContext?.('2d');
      if (ctx) drawFigure(ctx, stage.cur?.frame ?? null, { show: showRef.current, mode: snap.current?.opts.mode ?? 'upper', alpha: stage.alpha, outline: stage.outline(t) });
      id = requestAnimationFrame(paint);
    };
    if (typeof requestAnimationFrame === 'function') id = requestAnimationFrame(paint);
    const ticker = setInterval(() => {
      if (typeof requestAnimationFrame !== 'function') stage.update(snap.current, now(), statsRef.current);
      setTick((n) => n + 1);
    }, 250);
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
      clearInterval(ticker);
    };
  }, [stage]);

  // The run so far goes to the room every 30 s and when the page goes: it becomes the room's results.
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => {
      if (log.current) send.current({ summary: log.current.summary(now()) });
    }, SUMMARY_EVERY_MS);
    return () => {
      clearInterval(id);
      if (log.current) send.current({ summary: log.current.summary(now()) });
    };
  }, [live]);

  const setOpts = (next: Partial<Opts>) => {
    send.current({ opts: next });
    for (const [k, v] of Object.entries(next)) log.current?.change(`${k} ${String(v)}`, now());
    if (next.mode && log.current) log.current.mode = next.mode;
  };
  const changeShow = (s: Show) => {
    setShow(s);
    log.current?.change(`show ${s}`, now());
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey) return;
      const k = e.key.toLowerCase();
      if (k === 's') changeShow('skeleton');
      else if (k === 'o') changeShow('outline');
      else if (k === 'b') changeShow('both');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const copy = async () => {
    if (!log.current) return;
    try {
      await navigator.clipboard.writeText(log.current.text(now()));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const newRun = () => {
    if (log.current) send.current({ summary: log.current.summary(now()) });
    log.current = opts && ph === 'live' ? new RunLog(opts.mode, now()) : null;
    stage.reset();
    setCopied(false);
  };
  const end = async () => {
    if (log.current) send.current({ summary: log.current.summary(now()) });
    try {
      await api.post(`/rooms/${encodeURIComponent(roomId)}/end`, {});
    } catch {
      // Ended already, or not ours to end: going back is what matters.
    }
    window.location.hash = '#/';
  };

  if (notYours) return <p role="alert">This is someone else's Mirror. Start your own from the home page.</p>;
  if (room.status === 'ended')
    return (
      <section className="ended">
        <h2>This Mirror has ended</h2>
        <a href="#/">Back</a>
      </section>
    );

  const t = now();
  const run = log.current;
  const latNow = run?.latencyNow(t);
  const all = run?.latencyAll();
  const bound = sync.bound !== null && stats?.bound !== null && stats?.bound !== undefined ? sync.bound + stats.bound : null;
  const parts = stage.parts;
  const says = room.status === 'starting' ? 'Starting the room’s server (up to a minute)…' : !live ? 'Connecting…' : screenSays(ph, view?.msg);
  const faded = stage.faded;
  const pairing = live && (ph === 'none' || ph === 'away' || ph === 'unsupported');
  const restartable = ph === 'stopped' || ph === 'failed' || ph === 'denied' || ph === 'forbidden';
  const link = phoneLink(roomId);
  const demo = native.platform === 'fake';
  const mode = opts?.mode ?? 'upper';
  const sum = (a: number | null, b: number | null) => (a === null || b === null ? 0 : Math.max(0, a) + Math.max(0, b));
  const partsTotal = parts ? sum(parts.onPhone ?? 0, parts.toServer) + Math.max(0, parts.toDraw) : 0;

  return (
    <div className="mirror">
      <section className="stage" aria-label="Your wireframe">
        <div className="box">
          <canvas ref={canvas} width={540} height={960} aria-label="Your tracked body, as in a mirror" data-alpha={stage.alpha.toFixed(2)} />
          <span className="tag">Mirror</span>
          {pairing ? (
            <div className="pair">
              <a href={link} target="_blank" rel="noreferrer" className="qr-link">
                <QrCode text={link} label="QR code to open Mirror on your phone" />
              </a>
              <p>{says}</p>
              <p className="muted small">
                Or open Mirror on the phone and enter <strong className="code">{info.data?.room.code ?? '····'}</strong>
              </p>
            </div>
          ) : faded && live ? (
            <p className="lost" role="status">
              {faded === 'lost' ? `Can't see you. ${FRAMING[mode]}.` : faded === 'stale' && ph === 'live' ? 'No frames from the phone' : says}
            </p>
          ) : null}
          {!pairing && stage.cur && stage.cur.frame.people > 1 && <p className="people">{stage.cur.frame.people} people: following the biggest</p>}
        </div>
        {!pairing && says && !faded && <p className="muted small">{says}</p>}
        {restartable && (
          <button type="button" className="primary" onClick={() => send.current({ restart: true })}>
            Start again
          </button>
        )}
      </section>

      <aside className="panel">
        <div className="group" role="group" aria-label="Body">
          {(['upper', 'full'] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} disabled={!opts} onClick={() => setOpts({ mode: m })}>
              {m === 'upper' ? 'Upper body' : 'Full body'}
            </button>
          ))}
        </div>
        <div className="group" role="group" aria-label="Draw">
          {(['skeleton', 'outline', 'both'] as const).map((s) => (
            <button key={s} type="button" aria-pressed={show === s} onClick={() => changeShow(s)}>
              {s === 'both' ? 'Both' : s === 'skeleton' ? 'Skeleton' : 'Outline'}
            </button>
          ))}
        </div>
        <div className="group" role="group" aria-label="Phone">
          <button type="button" aria-pressed={!!opts?.outline} disabled={!opts} onClick={() => setOpts({ outline: !opts?.outline })}>
            Outline {opts?.outline ? 'on' : 'off'}
          </button>
          <button type="button" aria-pressed={opts?.preview === 'full'} disabled={!opts} onClick={() => setOpts({ preview: opts?.preview === 'full' ? 'inset' : 'full' })}>
            Phone preview: {opts?.preview === 'full' ? 'full screen' : 'inset'}
          </button>
        </div>
        <p className="muted small">Keys: S skeleton · O outline · B both. The phone restarts tracking when you change its settings.</p>

        <div className="latency" aria-label="Capture to draw">
          <h3>
            Capture to draw{demo ? ' (demo)' : ''} <span className="muted small">± {fmt(bound)} ms</span>
          </h3>
          <p className="big" data-testid="latency">
            p50 {fmt(latNow?.p50)} · p95 {fmt(latNow?.p95)} ms
          </p>
          <p className="muted small">
            Since start: p50 {fmt(all?.p50)} · p95 {fmt(all?.p95)} · max {fmt(all?.max)} ms. From the camera's timestamp to this page drawing it; the monitor's own delay isn't in it.
          </p>
          {parts && partsTotal > 0 && (
            <div className="bar" aria-label="Where the time goes">
              <span className="seg phone" style={{ flex: Math.max(0, parts.onPhone ?? 0) }} title="On the phone" />
              <span className="seg net" style={{ flex: Math.max(0, parts.toServer) }} title="Phone to server" />
              <span className="seg draw" style={{ flex: Math.max(0, parts.toDraw) }} title="Server to drawing" />
            </div>
          )}
          {parts && (
            <p className="muted small">
              On the phone {fmt(parts.onPhone)} · to the server {fmt(parts.toServer)} · to the drawing {fmt(parts.toDraw)} ms
            </p>
          )}
        </div>

        <dl className="stats">
          <div>
            <dt>Frames here</dt>
            <dd data-testid="desktop-rate">{run ? `${run.rate(t)}/s` : '-'}</dd>
          </div>
          <div>
            <dt>Phone page</dt>
            <dd>{stats ? `${stats.page}/s` : '-'}</dd>
          </div>
          <div>
            <dt>Processed</dt>
            <dd>{stats ? `${stats.processed}/s` : '-'}</dd>
          </div>
          <div>
            <dt>Tracked</dt>
            <dd>{stats ? `${stats.tracked}/s` : '-'}</dd>
          </div>
          <div>
            <dt>Phone latency</dt>
            <dd>{stats ? `${fmt(stats.latency.p50)}/${fmt(stats.latency.p95)} ms` : '-'}</dd>
          </div>
          <div>
            <dt>Vision</dt>
            <dd>{stats ? `${fmt(stats.vision.p50)}/${fmt(stats.vision.p95)} ms` : '-'}</dd>
          </div>
          <div>
            <dt>Heat</dt>
            <dd data-testid="thermal">{stats ? `${stats.thermal} · level ${stats.level}` : '-'}</dd>
          </div>
          <div>
            <dt>Outline</dt>
            <dd>{stats ? (stats.outline ? 'on' : opts?.outline ? 'off (phone hot)' : 'off') : '-'}</dd>
          </div>
          <div>
            <dt>Round trips</dt>
            <dd>
              {fmt(sync.rtt)} / {fmt(stats?.rtt)} ms
            </dd>
          </div>
          <div>
            <dt>Drops</dt>
            <dd>{stats ? Object.values(stats.drops).reduce((a, b) => a + b, 0) : '-'}</dd>
          </div>
        </dl>

        <div className="runlog">
          <p className="muted small">{run ? `Run: ${clock(run.elapsed(t))} · ${run.frames} frames` : 'The run log starts when the phone tracks.'}</p>
          <div className="row">
            <button type="button" disabled={!run} onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy the run log'}
            </button>
            <button type="button" disabled={!run} onClick={newRun}>
              New run
            </button>
            <button type="button" onClick={() => void end()}>
              End
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
