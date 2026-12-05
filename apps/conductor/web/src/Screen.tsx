/**
 * The desktop (device `screen`, `docs/specs/198-conductor.md`): the QR code that pairs the phone,
 * then a full-window field of particles that the hands steer, the music, a soft trace of the arms,
 * the small wireframe box, the controls and the numbers. The desktop owns the music: each new frame
 * becomes signals, gestures, sound parameters (applied when the snapshot arrives, not at the next
 * paint) and the particles' targets. It measures gesture to screen (body-room's `Stage`) and gesture
 * to sound, and copies the run log.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { native } from '@stacks/native';
import { clock, DEVICE, drawFigure, RunLog, screenSays, Stage, unpack, type BodyOpts, type PhoneStats, type PhoneStatus, type Show } from '@stacks/body-room';
import { CopyRunLog, now, useRoomClock } from '@stacks/body-room/react';
import { QrCode, useApi, useAsync, useGameRoom } from '@stacks/web';
import { Conductor, type ConductEvent } from '../../game/gestures';
import { Mapper, type Mapped } from '../../game/mapping';
import { PIECES, toScreen } from '../../game/music';
import { APP, type ClientEvent, type ConductState, type ScreenSnapshot, type ServerEvent, type Snapshot } from '../../game/protocol';
import { SignalTracker, type Signals } from '../../game/signals';
import { audioCtor, SCHEDULE_EVERY_MS, Synth } from './audio';
import { ConductLog, LAG_WARN_MS } from './conductlog';
import { Adaptive, Field, MAX_COUNT, MIN_COUNT, Sprites, START_COUNT, type FieldParams } from './particles';
import { primeSound, soundContext } from './sound';

/** The link the phone opens. */
export const phoneLink = (roomId: string, base = `${window.location.origin}${window.location.pathname}`) => `${base}#/phone/${encodeURIComponent(roomId)}`;

export const SAFETY =
  'Clear about 2 m around you and keep away from walls and lamps when you raise your arms. Put the phone on something steady where it can’t fall. Start with the volume low.';
export const FRAMING = { upper: 'Sit back until your raised hands stay in the picture', full: 'Step back until your feet show' } as const;
const RUN_LOG_TITLE = `${APP} run log (#198)`;
const SUMMARY_EVERY_MS = 30_000;
const STATE_WORDS: Record<ConductState, string> = { ready: 'Ready', playing: 'Playing', rest: 'Resting', paused: 'Paused' };

/** `?particles=N` fixes the count (400-4000) and turns the adaptive count off: for measuring. */
export function pinnedCount(search = typeof window !== 'undefined' ? window.location.search : ''): number | null {
  const n = Number(new URLSearchParams(search).get('particles'));
  return Number.isFinite(n) && n >= MIN_COUNT && n <= MAX_COUNT ? Math.round(n) : null;
}

/** How long End waits for the room to end itself before asking the API to. */
export const END_GRACE_MS = 1000;

const fmt = (v: number | null | undefined) => (v === null || v === undefined ? '-' : `${Math.round(v)}`);

export interface SaysInput {
  st: ConductState;
  mode: BodyOpts['mode'];
  /** Lost for this long (ms), or null. */
  lostMs: number | null;
  welcome: boolean;
  topOut: boolean;
  people: number;
}

/** What the screen says over the particles, or null. */
export function centreSays(s: SaysInput): string | null {
  if (s.st === 'paused') return `The music is waiting: step back into view. ${FRAMING[s.mode]}.`;
  if (s.lostMs !== null && s.lostMs >= 1000) return `Can't see you. ${FRAMING[s.mode]}.`;
  if (s.topOut) return s.mode === 'full' ? 'Your hands leave the picture when raised: step back.' : 'Your hands leave the picture when raised: sit back.';
  if (s.welcome && s.st === 'rest') return 'Welcome back: raise both hands to play.';
  if (s.st === 'ready') return 'Raise both hands above your head for a second to begin.';
  if (s.st === 'rest') return 'Resting. Raise both hands to play again, or your right hand alone for the next piece.';
  return null;
}

/** What the sound banner says (null: the sound is running). */
export function soundSays(supported: boolean, state: string | null): string | null {
  if (!supported) return "This browser can't play the sound. The particles still follow you.";
  if (state === null) return 'The sound is off: click to turn it on.';
  if (state !== 'running') return 'The browser paused the sound: click to turn it back on.';
  return null;
}

interface View {
  ph: PhoneStatus;
  msg?: string;
  opts: BodyOpts;
}

/** The arms' joints for the trace, in screen space (mirrored), by the same mapping as the hands. */
const TRACE: [string, string][] = [
  ['leftShoulder', 'leftElbow'],
  ['leftElbow', 'leftWrist'],
  ['rightShoulder', 'rightElbow'],
  ['rightElbow', 'rightWrist'],
  ['leftShoulder', 'rightShoulder'],
];

export function Screen({ roomId, mode: askMode }: { roomId: string; mode?: BodyOpts['mode'] }) {
  const api = useApi();
  const info = useAsync(() => api.get<{ room: { id: string; code: string } }>(`/rooms/${encodeURIComponent(roomId)}`), [roomId]);
  const [view, setView] = useState<View | null>(null);
  const [show, setShow] = useState<Show>('both');
  const [trace, setTrace] = useState(true);
  const [stats, setStats] = useState<PhoneStats | null>(null);
  const [notYours, setNotYours] = useState(false);
  const [volume, setVolume] = useState(0.7);
  const [muted, setMuted] = useState(false);
  const [, setTick] = useState(0);
  const [runId, setRunId] = useState(0);
  const snap = useRef<ScreenSnapshot | null>(null);
  const statsRef = useRef<PhoneStats | null>(null);
  const log = useRef<RunLog | null>(null);
  const clog = useRef<ConductLog | null>(null);
  clog.current ??= new ConductLog(now(), 'upper');
  const conductor = useRef(new Conductor()).current;
  const tracker = useRef<SignalTracker | null>(null);
  const mapper = useRef(new Mapper());
  const pinned = useMemo(() => pinnedCount(), []);
  const field = useRef(new Field(pinned ?? START_COUNT));
  const adaptive = useRef(new Adaptive(pinned ?? START_COUNT, now()));
  const sprites = useRef(new Sprites());
  const synth = useRef<Synth | null>(null);
  const latest = useRef<{ sig: Signals; mapped: Mapped } | null>(null);
  const lastSeq = useRef<number | null>(null);
  const wave = useRef<{ at: number; dir: number } | null>(null);
  const lagOver = useRef({ screen: false, sound: false });
  const onPongRef = useRef<(p: { c: number; s: number }) => void>(() => {});
  const leaveRef = useRef<() => Promise<void>>(async () => {});
  const big = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLCanvasElement>(null);
  const showRef = useRef(show);
  showRef.current = show;
  const traceRef = useRef(trace);
  traceRef.current = trace;
  const supported = useMemo(() => audioCtor() !== null, []);

  const room = useGameRoom<Snapshot, never, ClientEvent | ServerEvent>(notYours ? null : roomId, {
    device: DEVICE.screen,
    onState: (s) => {
      if ('refused' in s) return;
      const sc = s as ScreenSnapshot;
      snap.current = sc;
      setView((v) => (v && v.ph === sc.ph && v.msg === sc.msg && v.opts.mode === sc.opts.mode && v.opts.outline === sc.opts.outline && v.opts.preview === sc.opts.preview ? v : { ph: sc.ph, msg: sc.msg, opts: sc.opts }));
      if (sc.f && sc.f.s !== lastSeq.current) {
        lastSeq.current = sc.f.s;
        onFrame.current(sc);
      }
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
  const send = useRef(room.sendEvent);
  send.current = room.sendEvent;
  const { clock: sync, onPong } = useRoomClock(live, room.sendEvent);
  onPongRef.current = onPong;
  const stage = useMemo(() => new Stage(sync, () => log.current), [sync]);

  const ph = view?.ph ?? 'none';
  const opts = view?.opts;
  const mode = opts?.mode ?? 'upper';
  if (ph === 'live' && !log.current && opts) log.current = new RunLog(opts.mode, now(), RUN_LOG_TITLE);
  if (clog.current.mode !== mode) clog.current.mode = mode;

  /** The synth for the clicked context (made once there is one). */
  const ensureSynth = () => {
    const ctx = soundContext();
    if (synth.current && synth.current.ctx === ctx) return synth.current;
    synth.current?.close();
    synth.current = null;
    if (!ctx) return null;
    const s = new Synth(ctx);
    s.setVolume(volume);
    s.setMuted(muted);
    s.setSection(conductor.piece, conductor.sec);
    s.setState(conductor.st);
    synth.current = s;
    clog.current?.audioFacts(s.facts(), now());
    ctx.onstatechange = () => {
      clog.current?.audioFacts(s.facts(), now());
      setTick((n) => n + 1);
    };
    return s;
  };

  /** The music's events: to the room, the synth, the particles and the log. */
  const handle = (es: ConductEvent[], t: number) => {
    if (!es.length) return;
    clog.current!.piece = conductor.piece;
    clog.current?.events(es, t);
    const s = synth.current;
    for (const e of es) {
      if (e.kind === 'gesture' && (e.g === 'begin' || e.g === 'crescendo') && latest.current) field.current.burst(handsOf(latest.current.mapped), e.g === 'begin' ? 0.8 : 0.5);
      if (e.kind === 'gesture' && e.g === 'sweep') wave.current = { at: t, dir: e.dir ?? 1 };
    }
    s?.setSection(conductor.piece, conductor.sec);
    s?.setState(conductor.st);
    send.current({ conduct: conductor.conduct });
    setTick((n) => n + 1);
  };

  /** A new frame: signals, gestures and sound now; the particles take it at the next paint. */
  const onFrame = useRef<(sc: ScreenSnapshot) => void>(() => {});
  onFrame.current = (sc) => {
    const f = sc.f!;
    const t = now();
    if (!tracker.current || tracker.current.mode !== sc.opts.mode) tracker.current = new SignalTracker(sc.opts.mode);
    const sig = tracker.current.update(unpack(f), f.tc);
    handle(conductor.frame(sig, t), t);
    const mapped = mapper.current.map(sig, conductor.piece, conductor.sec);
    latest.current = { sig, mapped };
    const s = synth.current;
    let soundMs: number | null = null;
    if (s && s.ctx.state === 'running') {
      s.setCrescendo(conductor.crescendo);
      s.setSustain(conductor.sustain);
      s.apply(mapped);
      const scheduled = sync.toServer(t);
      if (scheduled !== null) soundMs = scheduled - f.tc + s.outMs();
    }
    clog.current?.frame(soundMs, sig.lagMs, sig.L, sig.R, t);
  };

  // Pick up a context the home page's Start made (a click there).
  useEffect(() => {
    ensureSynth();
    return () => {
      synth.current?.close();
      synth.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Time passing: lost tracking, the pause, the pulse's scheduler, the numbers.
  useEffect(() => {
    const tick = setInterval(() => handle(conductor.tick(now()), now()), 100);
    const pulse = setInterval(() => {
      const s = synth.current;
      if (s && s.ctx.state === 'running') s.schedule();
    }, SCHEDULE_EVERY_MS);
    const ui = setInterval(() => {
      if (typeof requestAnimationFrame !== 'function') stage.update(snap.current, now(), statsRef.current);
      setTick((n) => n + 1);
    }, 250);
    return () => {
      clearInterval(tick);
      clearInterval(pulse);
      clearInterval(ui);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  // Paint: the particles, the arm trace, the small wireframe box.
  useEffect(() => {
    let id = 0;
    let last = now();
    const paint = () => {
      const t = now();
      const dt = (t - last) / 1000;
      last = t;
      const work0 = now();
      stage.update(snap.current, t, statsRef.current);
      const p = fieldParams(latest.current?.mapped ?? null, conductor, t, wave.current);
      field.current.step(dt, p);
      const c = big.current;
      const ctx = c?.getContext?.('2d');
      if (c && ctx) {
        const w = c.clientWidth || c.width;
        const h = c.clientHeight || c.height;
        const dpr = Math.min(1.5, window.devicePixelRatio || 1);
        if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
          c.width = Math.round(w * dpr);
          c.height = Math.round(h * dpr);
        }
        field.current.draw(ctx, c.width, c.height, p, sprites.current);
        if (traceRef.current && latest.current && stage.cur) drawTrace(ctx, c.width, c.height, stage.cur.frame, latest.current.sig, stage.alpha);
      }
      const bctx = box.current?.getContext?.('2d');
      if (bctx) drawFigure(bctx, stage.cur?.frame ?? null, { show: showRef.current, mode: snap.current?.opts.mode ?? 'upper', alpha: stage.alpha, outline: stage.outline(t) });
      const n = adaptive.current.frame(now() - work0, t);
      if (n !== null && pinned === null) {
        field.current.resize(n);
        clog.current?.particles(n, t, 'frame time');
      }
      id = requestAnimationFrame(paint);
    };
    clog.current?.particles(field.current.count, now(), pinned === null ? 'start' : 'fixed by the link');
    if (typeof requestAnimationFrame === 'function') id = requestAnimationFrame(paint);
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  // The results go to the room every 30 s and when the page goes.
  useEffect(() => {
    if (!live) return;
    const sendResults = () => clog.current && send.current({ results: clog.current.results(now(), log.current) });
    const id = setInterval(sendResults, SUMMARY_EVERY_MS);
    send.current({ conduct: conductor.conduct });
    return () => {
      clearInterval(id);
      sendResults();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  // The link's mode (`#/room/<id>/standing` or `/seated`), once the room is live.
  const asked = useRef(false);
  useEffect(() => {
    if (!live || !opts || !askMode || asked.current) return;
    asked.current = true;
    if (opts.mode !== askMode) setOpts({ mode: askMode });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, opts, askMode]);

  const setOpts = (next: Partial<BodyOpts>) => {
    send.current({ opts: next });
    for (const [k, v] of Object.entries(next)) log.current?.change(`${k} ${String(v)}`, now());
    if (next.mode && log.current) log.current.mode = next.mode;
  };
  const command = (c: Parameters<Conductor['command']>[0]) => handle(conductor.command(c, now()), now());
  const turnOnSound = () => {
    const ctx = primeSound();
    if (ctx) ensureSynth();
    setTick((n) => n + 1);
  };
  const changeVolume = (v: number) => {
    setVolume(v);
    synth.current?.setVolume(v);
  };
  const toggleMute = () =>
    setMuted((m) => {
      synth.current?.setMuted(!m);
      return !m;
    });

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.repeat || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (k === ' ') {
      e.preventDefault();
      command(conductor.st === 'playing' ? 'rest' : 'begin');
    } else if (k === 'n') command('next');
    else if (k === 'arrowright') command('section');
    else if (k === 'm') toggleMute();
    else if (k === 'f') setTrace((v) => !v);
    else if (k === 's') setShow('skeleton');
    else if (k === 'o') setShow('outline');
    else if (k === 'b') setShow('both');
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const newRun = () => {
    const t = now();
    clog.current?.close(t);
    if (clog.current) send.current({ results: clog.current.results(t, log.current) });
    log.current = opts && ph === 'live' ? new RunLog(opts.mode, t, RUN_LOG_TITLE) : null;
    clog.current = new ConductLog(t, mode);
    clog.current.piece = conductor.piece;
    // The music goes on: a session under way carries into the new run's log.
    if (conductor.st !== 'ready') clog.current.carryOn(t);
    if (synth.current) clog.current.audioFacts(synth.current.facts(), t);
    clog.current.particles(field.current.count, t, 'new run');
    stage.reset();
    setRunId((n) => n + 1);
  };
  const end = async () => {
    handle(conductor.command('end', now()), now());
    // The room keeps these results and ends itself on the same message, so they can't come too late.
    if (clog.current) send.current({ results: clog.current.results(now(), log.current), end: true });
    // The POST is the fallback (no socket): give the message a moment to get there first.
    await new Promise((r) => setTimeout(r, END_GRACE_MS));
    try {
      await api.post(`/rooms/${encodeURIComponent(roomId)}/end`, {});
    } catch {
      // Ended already, or not ours to end: going back is what matters.
    }
    window.location.hash = '#/';
  };

  if (notYours) return <p role="alert">This is someone else's {APP}. Start your own from the home page.</p>;
  if (room.status === 'ended')
    return (
      <section className="ended">
        <h2>This {APP} room has ended</h2>
        <a href="#/">Back</a>
      </section>
    );

  const t = now();
  const run = log.current;
  const cl = clog.current;
  const screenNow = run?.latencyNow(t);
  const screenAll = run?.latencyAll();
  const soundNow = cl.soundNow(t);
  const soundAll = cl.soundAllStats();
  const overScreen = cl.checkLag('screen', screenNow?.p95 ?? null, t);
  const overSound = cl.checkLag('sound', soundNow.p95, t);
  lagOver.current = { screen: overScreen, sound: overSound };
  const bound = sync.bound !== null && stats?.bound !== null && stats?.bound !== undefined ? sync.bound + stats.bound : null;
  const parts = stage.parts;
  const says = room.status === 'starting' ? 'Starting the room’s server (up to a minute)…' : !live ? 'Connecting…' : screenSays(APP, ph, view?.msg);
  const pairing = live && (ph === 'none' || ph === 'away' || ph === 'unsupported');
  const restartable = ph === 'stopped' || ph === 'failed' || ph === 'denied' || ph === 'forbidden';
  const link = phoneLink(roomId);
  const demo = native.platform === 'fake';
  const sig = latest.current?.sig ?? null;
  const ctxState = synth.current ? synth.current.ctx.state : null;
  const banner = soundSays(supported, ctxState);
  const facts = synth.current?.facts() ?? cl.audio;
  const piece = PIECES[conductor.piece]!;
  const centre = pairing
    ? null
    : centreSays({ st: conductor.st, mode, lostMs: conductor.lostFor(t), welcome: conductor.welcome, topOut: !!sig?.topOut && conductor.st !== 'playing', people: sig?.people ?? 0 });
  const hold = conductor.holdProgress(t);
  const frameTime = adaptive.current.stats();

  return (
    <div className="conductor" data-music={conductor.st}>
      <section className="hall" aria-label="The particles">
        <canvas ref={big} className="field" aria-label="Particles that follow your hands" />
        <div className="hud">
          <p className="piece">
            <strong>{piece.name}</strong> · section {conductor.sec + 1} of 4 · <span data-testid="state">{STATE_WORDS[conductor.st]}</span>
          </p>
          <p className="muted small">
            {piece.scaleName} · {piece.bpm} bpm · {piece.chords[conductor.sec]!.name}
            {conductor.sustain ? ' · sustain' : ''}
            {conductor.crescendo ? ' · crescendo' : ''}
          </p>
        </div>
        {banner && (
          <button type="button" className="sound-banner" disabled={!supported} onClick={turnOnSound}>
            {banner}
          </button>
        )}
        {pairing ? (
          <div className="pair">
            <p className="safety">{SAFETY}</p>
            <a href={link} target="_blank" rel="noreferrer" className="qr-link">
              <QrCode text={link} label={`QR code to open ${APP} on your phone`} />
            </a>
            <p>{says}</p>
            <p className="muted small">
              Or open {APP} on the phone and enter <strong className="code">{info.data?.room.code ?? '····'}</strong>
            </p>
          </div>
        ) : (
          <>
            {centre && (
              <p className="centre" role="status">
                {centre}
              </p>
            )}
            {hold && hold.p > 0.05 && <div className="ring" style={{ ['--p' as string]: `${Math.round(hold.p * 360)}deg` }} aria-label={`Holding: ${hold.kind}`} />}
            {sig && sig.people > 1 && <p className="people">{sig.people} people in view: the biggest is followed</p>}
            {(overScreen || overSound) && (
              <p className="lag" role="status">
                Lag p95 {overSound ? `${fmt(soundNow.p95)} ms (sound)` : `${fmt(screenNow?.p95)} ms (screen)`}
              </p>
            )}
            {says && ph !== 'live' && (
              <p className="phone-says" role="alert">
                {says}
              </p>
            )}
          </>
        )}
        <div className="mini">
          <canvas ref={box} width={180} height={320} aria-label="Your tracked body, as in a mirror" data-alpha={stage.alpha.toFixed(2)} />
        </div>
        {restartable && (
          <button type="button" className="primary restart" onClick={() => send.current({ restart: true })}>
            Start again
          </button>
        )}
      </section>

      <aside className="panel">
        <div className="group" role="group" aria-label="Music">
          <button type="button" onClick={() => command('begin')} disabled={conductor.st === 'playing'}>
            Begin
          </button>
          <button type="button" onClick={() => command('rest')} disabled={conductor.st !== 'playing'}>
            Rest
          </button>
          <button type="button" onClick={() => command('section')}>
            Next section
          </button>
          <button type="button" onClick={() => command('next')}>
            Next piece
          </button>
        </div>
        <div className="group" role="group" aria-label="Sound">
          <label className="volume">
            Volume
            <input type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => changeVolume(Number(e.target.value))} />
          </label>
          <button type="button" aria-pressed={muted} onClick={toggleMute}>
            {muted ? 'Muted' : 'Mute'}
          </button>
        </div>
        <div className="group" role="group" aria-label="Body">
          {(['upper', 'full'] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} disabled={!opts} onClick={() => setOpts({ mode: m })}>
              {m === 'upper' ? 'Seated' : 'Standing'}
            </button>
          ))}
          <button type="button" aria-pressed={!!opts?.outline} disabled={!opts} onClick={() => setOpts({ outline: !opts?.outline })}>
            Outline {opts?.outline ? 'on' : 'off'}
          </button>
        </div>
        <div className="group" role="group" aria-label="Draw">
          {(['skeleton', 'outline', 'both'] as const).map((s) => (
            <button key={s} type="button" aria-pressed={show === s} onClick={() => setShow(s)}>
              {s === 'both' ? 'Both' : s === 'skeleton' ? 'Skeleton' : 'Outline'}
            </button>
          ))}
          <button type="button" aria-pressed={trace} onClick={() => setTrace((v) => !v)}>
            Arm trace
          </button>
        </div>
        <p className="muted small">Keys: Space begin/rest · → section · N piece · M mute · F trace · S/O/B box.</p>

        <div className="latency" aria-label="Latency">
          <h3>
            Gesture to screen{demo ? ' (demo)' : ''} <span className="muted small">± {fmt(bound)} ms</span>
          </h3>
          <p className="big" data-testid="screen-latency">
            p50 {fmt(screenNow?.p50)} · p95 {fmt(screenNow?.p95)} ms
          </p>
          <p className="muted small">
            Since start: p50 {fmt(screenAll?.p50)} · p95 {fmt(screenAll?.p95)} · max {fmt(screenAll?.max)} ms
            {parts ? ` · phone ${fmt(parts.onPhone)} · to server ${fmt(parts.toServer)} · to draw ${fmt(parts.toDraw)}` : ''}
          </p>
          <h3>Gesture to sound</h3>
          <p className="big" data-testid="sound-latency">
            p50 {fmt(soundNow.p50)} · p95 {fmt(soundNow.p95)} ms
          </p>
          <p className="muted small">
            Since start: p50 {fmt(soundAll.p50)} · p95 {fmt(soundAll.p95)} · max {fmt(soundAll.max)} ms. Smoothing lag {fmt(sig?.lagMs)} ms (separate). Warns over {LAG_WARN_MS} ms.
          </p>
        </div>

        <dl className="stats">
          <div>
            <dt>Sound</dt>
            <dd data-testid="audio">{facts ? `${facts.sampleRate} Hz · ${facts.state}` : supported ? 'off' : 'none'}</dd>
          </div>
          <div>
            <dt>Audio base / out</dt>
            <dd>{facts ? `${fmt(facts.base === null ? null : facts.base * 1000)} / ${facts.output === null ? 'n/a' : fmt(facts.output * 1000)} ms` : '-'}</dd>
          </div>
          <div>
            <dt>Particles</dt>
            <dd data-testid="particles">{field.current.count}</dd>
          </div>
          <div>
            <dt>Frame time</dt>
            <dd>
              {fmt(frameTime.p50)}/{fmt(frameTime.p95)} ms
            </dd>
          </div>
          <div>
            <dt>Frames here</dt>
            <dd data-testid="desktop-rate">{run ? `${run.rate(t)}/s` : '-'}</dd>
          </div>
          <div>
            <dt>Phone page</dt>
            <dd>{stats ? `${stats.page}/s` : '-'}</dd>
          </div>
          <div>
            <dt>Tracked</dt>
            <dd>{stats ? `${stats.tracked}/s` : '-'}</dd>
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
            <dt>People</dt>
            <dd>{sig ? sig.people : '-'}</dd>
          </div>
          <div>
            <dt>Wrists</dt>
            <dd>{sig ? `${sig.L.present ? 'L' : '·'} ${sig.R.present ? 'R' : '·'}` : '-'}</dd>
          </div>
        </dl>

        <div className="runlog">
          <p className="muted small">{run ? `Run: ${clock(run.elapsed(t))} · ${run.frames} frames` : 'The run log starts when the phone tracks.'}</p>
          <CopyRunLog text={() => cl.copyText(now(), log.current, adaptive.current.stats())} resetKey={runId} fileName="conductor-run-log.txt" />
          <div className="row">
            <button type="button" onClick={newRun}>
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

function handsOf(m: Mapped) {
  return [m.L, m.R].filter((h) => h.on).map((h) => ({ x: h.at.x, y: h.at.y, pull: h.pull, emit: h.emit, hue: h.hue }));
}

/** The particles' parameters for this paint. */
export function fieldParams(m: Mapped | null, c: Conductor, t: number, wave: { at: number; dir: number } | null): FieldParams {
  const lost = c.lostFor(t);
  const bright = c.st === 'paused' ? 0.35 : lost !== null ? 0.6 : c.st === 'ready' ? 0.75 : 1;
  const w = wave && t - wave.at < 1500 ? Math.sin(((t - wave.at) / 1500) * Math.PI) * 60 * wave.dir : 0;
  return {
    hands: m && lost === null ? handsOf(m) : [],
    width: m?.width ?? 0.2,
    glow: m?.glow ?? 1,
    speed: m?.speed ?? 0.1,
    hang: c.sustain,
    bright,
    shift: w,
  };
}

/** The arms as soft glowing lines, by the same body-unit mapping as the hands (mirrored). */
function drawTrace(ctx: CanvasRenderingContext2D, w: number, h: number, frame: ReturnType<typeof unpack>, sig: Signals, alpha: number) {
  if (!sig.seen) return;
  const pt = (name: string) => {
    const j = frame.joints[name as keyof typeof frame.joints];
    if (!j) return null;
    const x = -(j.x * frame.size.w - sig.origin.x) / sig.u;
    const hh = (sig.origin.y - j.y * frame.size.h) / sig.u;
    const s = toScreen(x, hh);
    return { x: s.x * w, y: s.y * h };
  };
  ctx.save();
  ctx.globalAlpha = 0.2 * alpha;
  ctx.strokeStyle = '#e8f0ff';
  ctx.lineWidth = Math.max(3, w / 300);
  ctx.lineCap = 'round';
  ctx.shadowColor = '#9fc3ff';
  ctx.shadowBlur = 12;
  for (const [a, b] of TRACE) {
    const p = pt(a);
    const q = pt(b);
    if (!p || !q) continue;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(q.x, q.y);
    ctx.stroke();
  }
  ctx.restore();
}
