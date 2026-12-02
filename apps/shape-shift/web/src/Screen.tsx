/**
 * The desktop (device `screen`, `docs/specs/179-shape-shift.md`, "Display"): the QR code that pairs
 * the phone, the player's live wireframe (mirrored) with the silhouettes drifting toward them, the
 * game's state and controls, the phone's numbers, and the run log.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { native } from '@stacks/native';
import { clock, DEVICE, drawFigure, RunLog, screenSays, Stage, type BodyOpts, type PhoneStats, type PhoneStatus, type Show } from '@stacks/body-room';
import { now, useRoomClock } from '@stacks/body-room/react';
import { QrCode, useApi, useAsync, useGameRoom } from '@stacks/web';
import { calSays } from '../../game/calibrate';
import { BUDGET, DEFAULT_BUDGET_MS } from '../../game/pacing';
import { POSES, STANDARD, type Proportions } from '../../game/poses';
import { APP, type ClientEvent, type Command, type GameResult, type GameView, type ScreenSnapshot, type ServerEvent, type Snapshot, type Verdict } from '../../game/protocol';
import { GameLog } from './gamelog';
import { approach, drawSilhouette, silhouettePoints } from './silhouette';

/** The link the phone opens. */
export const phoneLink = (roomId: string, base = `${window.location.origin}${window.location.pathname}`) => `${base}#/phone/${encodeURIComponent(roomId)}`;

export const SAFETY =
  "Clear about 2 m around you. Shape Shift never needs a jump, a squat or a step toward the screen; if a pose doesn't feel right, skip it. Put the phone on something steady where it can't fall.";
export const FRAMING = { upper: 'Sit back until both hands show', full: 'Step back until your feet show' } as const;
const STATE_WORDS = { lobby: 'Waiting for the phone', calib: 'Hold a T', count: 'Get ready', play: 'Playing', paused: 'Paused', over: 'Results' } as const;
const GRADE = { perfect: 'Perfect', good: 'Good', miss: 'Miss' } as const;
const PAUSE_WORDS = {
  lost: 'Paused: come back and hold a T.',
  phone: 'Paused: the phone stopped tracking.',
  screen: 'Paused: the screen left.',
  desk: 'Paused: hold a T (or Resume) to go on.',
} as const;
const RECAL_WORDS = 'Recalibrating: hold a T to go on.';

const fmt = (v: number | null | undefined) => (v === null || v === undefined ? '-' : `${Math.round(v)}`);
const SUMMARY_EVERY_MS = 30_000;
/** How long a verdict's lit-up silhouette stays. */
const FLASH_MS = 900;

interface View {
  ph: PhoneStatus;
  msg?: string;
  opts: BodyOpts;
  g: GameView;
}

/** What the box says over the picture, or null. */
export function boxSays(g: GameView, mode: BodyOpts['mode'], faded: string | null): string | null {
  if (g.st === 'calib') {
    if (g.cal?.fail) return `Calibration didn't work${g.cal.why ? `: ${calSays(g.cal.why, mode, g.cal.j)}` : '.'}`;
    if (g.cal?.why && g.cal.why !== 'nobody') return calSays(g.cal.why, mode, g.cal.j);
    return `${FRAMING[mode]}, then hold a T (arms straight out) for a second.`;
  }
  if (g.st === 'paused') return g.rc && (g.pc ?? 'desk') === 'desk' ? RECAL_WORDS : PAUSE_WORDS[g.pc ?? 'desk'];
  if (g.st === 'over') return 'Hold a T for another game.';
  if (faded === 'lost' && (g.st === 'play' || g.st === 'count')) return `Can't see you. ${FRAMING[mode]}.`;
  return null;
}

/** `mode`: the body mode to ask for once the room is live (the link `#/room/<id>/standing` or `/seated`). */
export function Screen({ roomId, mode: askMode }: { roomId: string; mode?: BodyOpts['mode'] }) {
  const api = useApi();
  const info = useAsync(() => api.get<{ room: { id: string; code: string } }>(`/rooms/${encodeURIComponent(roomId)}`), [roomId]);
  const [view, setView] = useState<View | null>(null);
  const [show, setShow] = useState<Show>('both');
  const [stats, setStats] = useState<PhoneStats | null>(null);
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [result, setResult] = useState<GameResult | null>(null);
  const [notYours, setNotYours] = useState(false);
  const [copied, setCopied] = useState(false);
  const [budget, setBudget] = useState(DEFAULT_BUDGET_MS);
  const [, setTick] = useState(0);
  const snap = useRef<{ s: ScreenSnapshot; at: number } | null>(null);
  const statsRef = useRef<PhoneStats | null>(null);
  const log = useRef<RunLog | null>(null);
  // The game's lines start with the page, so the first calibration is in them.
  const game = useRef<GameLog | null>(null);
  game.current ??= new GameLog(now());
  const prop = useRef<Proportions>(STANDARD);
  const flash = useRef<{ v: Verdict; at: number } | null>(null);
  const onPongRef = useRef<(p: { c: number; s: number }) => void>(() => {});
  const leaveRef = useRef<() => Promise<void>>(async () => {});
  const canvas = useRef<HTMLCanvasElement>(null);
  const showRef = useRef(show);
  showRef.current = show;

  const room = useGameRoom<Snapshot, never, ClientEvent | ServerEvent>(notYours ? null : roomId, {
    device: DEVICE.screen,
    onState: (s) => {
      if ('refused' in s || !('g' in s) || 'run' in s) return;
      const sc = s as ScreenSnapshot;
      snap.current = { s: sc, at: now() };
      if (sc.g.st === 'calib' || sc.g.st === 'paused') game.current?.reason(sc.g.cal?.why);
      if (sc.g.st === 'play') {
        const p95 = log.current?.latencyNow(now())?.p95 ?? null;
        game.current?.lag(p95 !== null && p95 > sc.g.b, p95, sc.g.b, now());
      }
      // The budget picker follows the room's between games (after a reload too).
      if (sc.g.st !== 'count' && sc.g.st !== 'play' && sc.g.st !== 'paused') setBudget((b) => (b === sc.g.b ? b : sc.g.b));
      // Re-render on anything the panel shows, not on every moving silhouette.
      setView((v) =>
        v && v.ph === sc.ph && v.msg === sc.msg && v.opts.mode === sc.opts.mode && v.opts.outline === sc.opts.outline && v.g.st === sc.g.st && v.g.sc === sc.g.sc && v.g.i === sc.g.i && v.g.pc === sc.g.pc && v.g.b === sc.g.b && v.g.rc === sc.g.rc
          ? v
          : { ph: sc.ph, msg: sc.msg, opts: sc.opts, g: sc.g },
      );
    },
    onEvent: (e) => {
      const ev = e as ServerEvent;
      const t = now();
      if ('pong' in ev) onPongRef.current(ev.pong);
      else if ('stats' in ev) {
        statsRef.current = ev.stats;
        setStats(ev.stats);
        log.current?.stats(ev.stats, t);
      } else if ('notYours' in ev) {
        setNotYours(true);
        void leaveRef.current();
      } else if ('verdict' in ev) {
        flash.current = { v: ev.verdict, at: t };
        // A game's first verdict starts its list afresh, however the game started.
        setVerdicts((vs) => (ev.verdict.i === 0 ? [ev.verdict] : [...vs, ev.verdict]));
        game.current?.verdict(ev.verdict, t);
      } else if ('cal' in ev) {
        prop.current = ev.cal.prop;
        if (!ev.cal.again) game.current?.calibrated(!!ev.cal.standard, t);
      } else if ('phase' in ev) {
        if (ev.phase.st === 'calib' && !ev.phase.fail) setResult(null);
        if (ev.phase.st === 'count') {
          setResult(null);
          // A new game starts its list afresh, even if it ends before its first verdict.
          if (ev.phase.fresh) setVerdicts([]);
        }
        game.current?.phase(ev.phase, t);
      } else if ('over' in ev) {
        setResult(ev.over);
        game.current?.over(ev.over, t);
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
  const g = view?.g;
  // The run log starts when the phone first tracks.
  if (ph === 'live' && !log.current && opts) {
    log.current = new RunLog(opts.mode, now(), `${APP} run log (#179 Phase 3)`);
  }

  // Draw every animation frame: the wireframe, then the silhouettes over it.
  useEffect(() => {
    let id = 0;
    const paint = () => {
      const t = now();
      const cur = snap.current;
      stage.update(cur ? { f: cur.s.f, ph: cur.s.ph, opts: cur.s.opts } : null, t, statsRef.current);
      const ctx = canvas.current?.getContext?.('2d');
      if (ctx && cur) {
        const mode = cur.s.opts.mode;
        drawFigure(ctx, stage.cur?.frame ?? null, { show: showRef.current, mode, alpha: stage.alpha, outline: stage.outline(t) });
        const neckJ = stage.cur?.tracked ? stage.cur.frame.joints.neck : undefined;
        const neck = neckJ ? { x: neckJ.x, y: neckJ.y } : null;
        const fl = flash.current;
        if (fl && t - fl.at < FLASH_MS) {
          const pts = silhouettePoints(fl.v.pose, mode, prop.current, neck, 1);
          if (pts) drawSilhouette(ctx, pts, mode, { progress: 1, grades: fl.v.features ?? [] });
        }
        const moving = cur.s.g.st === 'play' ? t - cur.at : 0;
        for (const [pose, until, visible] of [...(cur.s.g.sil ?? [])].reverse()) {
          const p = approach(until - moving, visible);
          const pts = silhouettePoints(pose, mode, prop.current, neck, p);
          if (pts) drawSilhouette(ctx, pts, mode, { progress: p });
        }
      } else ctx?.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      id = requestAnimationFrame(paint);
    };
    if (typeof requestAnimationFrame === 'function') id = requestAnimationFrame(paint);
    const ticker = setInterval(() => {
      if (typeof requestAnimationFrame !== 'function') stage.update(snap.current ? { f: snap.current.s.f, ph: snap.current.s.ph, opts: snap.current.s.opts } : null, now(), statsRef.current);
      setTick((n) => n + 1);
    }, 250);
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
      clearInterval(ticker);
    };
  }, [stage]);

  const asked = useRef(false);
  useEffect(() => {
    if (!live || !askMode || asked.current) return;
    asked.current = true;
    send.current({ opts: { mode: askMode } });
  }, [live, askMode]);

  // The run's telemetry goes to the room every 30 s and when the page goes: it joins the room's results.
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

  const command = (c: Command) => {
    send.current({ game: c });
    log.current?.change(`game ${c}`, now());
  };
  const setOpts = (next: Partial<BodyOpts>) => {
    send.current({ opts: next });
    for (const [k, v] of Object.entries(next)) log.current?.change(`${k} ${String(v)}`, now());
    if (next.mode && log.current) log.current.mode = next.mode;
  };
  const changeBudget = (b: number) => {
    setBudget(b);
    send.current({ budget: b });
    log.current?.change(`budget ${b}`, now());
  };
  const changeShow = (s: Show) => {
    setShow(s);
    log.current?.change(`show ${s}`, now());
  };

  const stRef = useRef(g?.st);
  stRef.current = g?.st;
  const commandRef = useRef(command);
  commandRef.current = command;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement || e.metaKey || e.ctrlKey) return;
      const k = e.key.toLowerCase();
      if (k === 's') changeShow('skeleton');
      else if (k === 'o') changeShow('outline');
      else if (k === 'b') changeShow('both');
      else if (k === ' ' && !(e.target instanceof HTMLButtonElement)) {
        const st = stRef.current;
        if (st === 'play' || st === 'count') commandRef.current('pause');
        else if (st === 'paused') commandRef.current('resume');
        else return;
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const copy = async () => {
    if (!log.current) return;
    try {
      await navigator.clipboard.writeText(log.current.text(now(), game.current?.text(g?.b ?? budget) ?? []));
      setCopied(true);
    } catch {
      setCopied(false);
    }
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

  if (notYours) return <p role="alert">This is someone else's {APP}. Start your own from the home page.</p>;
  if (room.status === 'ended')
    return (
      <section className="ended">
        <h2>This game has ended</h2>
        <a href="#/">Back</a>
      </section>
    );

  const t = now();
  const run = log.current;
  const latNow = run?.latencyNow(t);
  const all = run?.latencyAll();
  const bound = sync.bound !== null && stats?.bound !== null && stats?.bound !== undefined ? sync.bound + stats.bound : null;
  const parts = stage.parts;
  const says = room.status === 'starting' ? 'Starting the room’s server (up to a minute)…' : !live ? 'Connecting…' : screenSays(APP, ph, view?.msg);
  const pairing = live && (ph === 'none' || ph === 'away' || ph === 'unsupported');
  const restartable = ph === 'stopped' || ph === 'failed' || ph === 'denied' || ph === 'forbidden';
  const link = phoneLink(roomId);
  const demo = native.platform === 'fake';
  const mode = opts?.mode ?? 'upper';
  const snapG = snap.current?.s.g;
  const st = g?.st ?? 'lobby';
  const over = latNow?.p95 !== null && latNow?.p95 !== undefined && g && latNow.p95 > g.b;
  const inBox = g && live && !pairing ? boxSays(snapG ?? g, mode, stage.faded) : null;
  const next = snapG?.sil?.[0];
  const best = verdicts.reduce((m, v) => Math.max(m, v.streak), 0);
  const people = stage.cur?.frame.people ?? 0;

  return (
    <div className="mirror">
      <section className="stage" aria-label="Your game">
        <div className="box">
          <canvas ref={canvas} width={540} height={960} aria-label="Your tracked body, as in a mirror, and the shapes coming at you" data-alpha={stage.alpha.toFixed(2)} />
          <span className="tag">{STATE_WORDS[st]}</span>
          {next && st === 'play' && <span className="next">Next: {POSES[next[0]]?.name}</span>}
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
          ) : null}
          {st === 'count' && snapG?.cd !== undefined && (
            <p className="countdown" aria-live="polite">
              {Math.max(1, Math.ceil(snapG.cd / 1000))}
            </p>
          )}
          {st === 'calib' && snapG?.cal && !snapG.cal.fail && (
            <div className="ring" role="progressbar" aria-label="Holding the T" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(snapG.cal.p * 100)} style={{ ['--p' as string]: `${snapG.cal.p * 360}deg` }} />
          )}
          {flash.current && t - flash.current.at < FLASH_MS && (
            <p className={`grade ${flash.current.v.grade}`} role="status">
              {GRADE[flash.current.v.grade]} {flash.current.v.points > 0 ? `+${flash.current.v.points}` : ''}
            </p>
          )}
          {inBox && (
            <p className="lost" role="status">
              {inBox}
            </p>
          )}
          {!pairing && people > 1 && <p className="people">{people} people in view: the biggest is followed</p>}
        </div>
        {!pairing && says && <p className="muted small">{says}</p>}
        {restartable && (
          <button type="button" className="primary" onClick={() => send.current({ restart: true })}>
            Start again
          </button>
        )}
        {st === 'calib' && snapG?.cal?.fail && (
          <div className="row">
            <button type="button" className="primary" onClick={() => command('recalibrate')}>
              Try again
            </button>
            <button type="button" onClick={() => command('standard')}>
              Play with standard sizes
            </button>
          </div>
        )}
      </section>

      <aside className="panel">
        <div className="scoreboard" aria-label="Score">
          <div>
            <span className="muted small">Score</span>
            <strong data-testid="score">{g?.sc ?? 0}</strong>
          </div>
          <div>
            <span className="muted small">Streak</span>
            <strong>{g?.sk ?? 0}</strong>
          </div>
          <div>
            <span className="muted small">Shape</span>
            <strong>{g && (st === 'count' || st === 'play' || st === 'paused') ? `${Math.min(g.i + 1, g.n)} of ${g.n}` : '-'}</strong>
          </div>
          <div>
            <span className="muted small">State</span>
            <strong data-testid="state">{STATE_WORDS[st]}</strong>
          </div>
        </div>

        <div className="group" role="group" aria-label="Game">
          {(st === 'calib' || st === 'over') && (
            <button type="button" className="primary" disabled={ph !== 'live'} onClick={() => command(st === 'over' ? 'new' : 'start')}>
              {st === 'over' ? 'New game' : 'Start game'}
            </button>
          )}
          {(st === 'play' || st === 'count') && (
            <button type="button" onClick={() => command('pause')}>
              Pause
            </button>
          )}
          {st === 'paused' && (
            <button type="button" className="primary" disabled={!!g?.rc} title={g?.rc ? 'Hold a T to recalibrate and go on' : undefined} onClick={() => command('resume')}>
              Resume
            </button>
          )}
          <button type="button" disabled={st === 'lobby'} onClick={() => command('recalibrate')}>
            Recalibrate
          </button>
          {(st === 'play' || st === 'count' || st === 'paused') && (
            <button type="button" onClick={() => command('end')}>
              End game
            </button>
          )}
        </div>
        <p className="muted small">Hold a T to start and to resume; step out of view to pause. Space pauses and resumes here.</p>

        {result && (
          <div className="results" aria-label="Results">
            <h3>
              {result.score} <span className="muted small">of {result.max}</span>
            </h3>
            <p className="small">
              {result.perfect} Perfect · {result.good} Good · {result.miss} Miss · best streak {best}
              {result.standard ? ' · standard sizes' : ''}
            </p>
            <ol className="grades">
              {verdicts.map((v) => (
                <li key={v.i} className={v.grade}>
                  {POSES[v.pose]?.name}: {GRADE[v.grade]}
                </li>
              ))}
            </ol>
            <p className="muted small">Hold a T for another game.</p>
          </div>
        )}

        <div className="group" role="group" aria-label="Body">
          {(['upper', 'full'] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} disabled={!opts || st === 'play' || st === 'count' || st === 'paused'} onClick={() => setOpts({ mode: m })}>
              {m === 'upper' ? 'Seated (upper body)' : 'Standing (full body)'}
            </button>
          ))}
        </div>
        <div className="group" role="group" aria-label="Draw">
          {(['skeleton', 'outline', 'both'] as const).map((s) => (
            <button key={s} type="button" aria-pressed={show === s} onClick={() => changeShow(s)}>
              {s === 'both' ? 'Both' : s === 'skeleton' ? 'Skeleton' : 'Outline'}
            </button>
          ))}
          <button type="button" aria-pressed={!!opts?.outline} disabled={!opts} onClick={() => setOpts({ outline: !opts?.outline })}>
            Phone outline {opts?.outline ? 'on' : 'off'}
          </button>
        </div>
        <label className="row small">
          Latency budget
          <select value={budget} onChange={(e) => changeBudget(Number(e.target.value))}>
            {Array.from({ length: (BUDGET.max - BUDGET.min) / BUDGET.step + 1 }, (_, k) => BUDGET.min + k * BUDGET.step).map((b) => (
              <option key={b} value={b}>
                {b} ms
              </option>
            ))}
          </select>
          <span className="muted">(next game)</span>
        </label>

        <div className="latency" aria-label="Capture to draw">
          <h3>
            Capture to draw{demo ? ' (demo)' : ''} <span className="muted small">± {fmt(bound)} ms</span>
          </h3>
          <p className="big" data-testid="latency">
            p50 {fmt(latNow?.p50)} · p95 {fmt(latNow?.p95)} ms
          </p>
          {over && (
            <p className="ask small" role="status">
              Lag p95 {fmt(latNow?.p95)} ms is over the game's budget of {g!.b} ms.
            </p>
          )}
          <p className="muted small">
            Since start: p50 {fmt(all?.p50)} · p95 {fmt(all?.p95)} · max {fmt(all?.max)} ms
            {parts ? ` · on the phone ${fmt(parts.onPhone)} · to the server ${fmt(parts.toServer)} · to the drawing ${fmt(parts.toDraw)} ms` : ''}
          </p>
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
            <dd>{stage.cur ? people : '-'}</dd>
          </div>
          <div>
            <dt>Late frames</dt>
            <dd data-testid="late">{snapG?.lt ?? 0}</dd>
          </div>
        </dl>

        <div className="runlog">
          <p className="muted small">{run ? `Run: ${clock(run.elapsed(t))} · ${run.frames} frames` : 'The run log starts when the phone tracks.'}</p>
          <div className="row">
            <button type="button" disabled={!run} onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy the run log'}
            </button>
            <button type="button" onClick={() => void end()}>
              Leave
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
