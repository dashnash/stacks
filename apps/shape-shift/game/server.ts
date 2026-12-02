/**
 * Shape Shift's room (`docs/specs/179-shape-shift.md`): the desktop (`screen`) and the phone
 * (`phone`) of one person, linked by `@stacks/body-room`'s `PhoneLink` (Mirror's room). On top of
 * it the room runs the game: it reads the T to calibrate, start and resume (only when the game isn't
 * running), pauses when tracking is lost, scores every frame by its capture time against the
 * silhouette whose window it falls in, and decides each silhouette a budget after it arrives.
 */
import { defineGame, type GameRoom } from '@stacks/game-server';
import { DEFAULT_OPTS, PhoneLink, SCREEN_GONE_END_MS, unpack, validOpts, type BodyOpts, type RunSummary } from '@stacks/body-room';
import { isTracked, type BodyMode } from '@stacks/native';
import { features, MODE_FEATURES } from './angles';
import { CAL_GIVE_UP_MS, STANDARD_CAL, TCalibrator, type Calibration } from './calibrate';
import { COUNTDOWN_MS, decideAfter, DEFAULT_BUDGET_MS, GAME_LENGTH, paceFor, sequence, validBudget, type Pace } from './pacing';
import { POSES, targetsFor, type Targets } from './poses';
import {
  COMMANDS,
  LOST_PAUSE_MS,
  QUIT_AWAY_MS,
  STALE_LOST_MS,
  TICK_HZ,
  type Command,
  type GameResult,
  type GameState,
  type GameView,
  type PauseCause,
  type Results,
  type ServerEvent,
  type Snapshot,
  type Verdict,
} from './protocol';
import { bestHold, GRACE_MS, gradeOf, limbGrades, pointsFor, scoreFrame, type Sample } from './score';

interface Sil {
  pose: number;
  targets: Targets;
  /** Arrival, in game ms (the game clock stops while not playing). */
  A: number;
  pace: Pace;
  samples: Sample[];
  decided: boolean;
  late: number;
}

interface Game {
  mode: BodyMode;
  budget: number;
  sils: Sil[];
  /** The first undecided silhouette. */
  next: number;
  score: number;
  streak: number;
  counts: { perfect: number; good: number; miss: number };
  pauses: number;
  calibrations: number;
  standard: boolean;
  /** Server ms when it started, and game ms now (frozen while not playing). */
  startedAt: number;
  now: number;
}

export interface State {
  room: GameRoom<ServerEvent>;
  link: PhoneLink;
  startedAt: number;
  opts: BodyOpts;
  run: number;
  budget: number;
  st: GameState;
  pc: PauseCause | undefined;
  cal: Calibration | null;
  calibrator: TCalibrator;
  calStartedAt: number;
  calFailed: boolean;
  /** Recalibrate was pressed mid-game: only a T (or standard sizes) goes on, not the desktop's Resume. */
  needT: boolean;
  game: Game | null;
  seed: number;
  countUntil: number;
  /** Server ms the state last changed. */
  since: number;
  /** While playing: the server ms and game ms the play segment started at. */
  clock: { server0: number; game0: number } | null;
  /** Server ms when tracking was lost (null while tracked), and when the last frame came. */
  lostSince: number | null;
  lastFrameAt: number;
  games: GameResult[];
  summary: RunSummary | null;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nullable = (v: unknown) => v === null || fin(v);
const pairList = (v: unknown, second: (x: unknown) => boolean) => Array.isArray(v) && v.length <= 200 && v.every((x) => Array.isArray(x) && x.length === 2 && fin(x[0]) && second(x[1]));

/** The desktop's run summary (a browser sends it): only the full shape goes on the room's results. Ported from Mirror. */
export function validSummary(v: unknown): RunSummary | null {
  if (!isObj(v)) return null;
  const lat = v.latency;
  const rate = v.rate;
  if (!fin(v.seconds) || (v.mode !== 'upper' && v.mode !== 'full') || !fin(v.frames)) return null;
  if (!isObj(lat) || !nullable(lat.p50) || !nullable(lat.p95) || !nullable(lat.max) || !nullable(lat.bound)) return null;
  if (!isObj(rate) || !nullable(rate.desktop) || !nullable(rate.page)) return null;
  if (!pairList(v.thermal, (x) => typeof x === 'string' && x.length <= 16) || !pairList(v.levels, fin)) return null;
  return {
    seconds: v.seconds,
    mode: v.mode,
    frames: v.frames,
    latency: { p50: lat.p50 as number | null, p95: lat.p95 as number | null, max: lat.max as number | null, bound: lat.bound as number | null },
    rate: { desktop: rate.desktop as number | null, page: rate.page as number | null },
    thermal: v.thermal as [number, string][],
    levels: v.levels as [number, number][],
  };
}

/** The best possible score for a game of `n` (every silhouette Perfect, the streak growing). */
export const maxScore = (n = GAME_LENGTH) => Array.from({ length: n }, (_, k) => pointsFor('perfect', k)).reduce((a, b) => a + b, 0);

const inGame = (st: GameState) => st === 'count' || st === 'play' || st === 'paused';
/** The T is read only when the game isn't running. */
const readsT = (st: GameState) => st === 'calib' || st === 'paused' || st === 'over';

/** Send to the owner's seats (screen and phone). */
function toOwner(s: State, e: ServerEvent) {
  for (const p of s.room.players) if (s.link.mine(p)) s.room.send(p.id, e);
}
function toScreens(s: State, e: ServerEvent) {
  for (const p of s.link.screens()) s.room.send(p.id, e);
}

/** The results stay up this long before a T starts another game. */
export const OVER_HOLD_MS = 3000;

function setState(s: State, st: GameState, pc?: PauseCause, fresh?: boolean) {
  s.st = st;
  s.pc = pc;
  s.since = s.room.elapsedMs;
  s.calibrator.drop();
  if (st === 'calib') {
    s.calibrator.reset();
    s.calStartedAt = s.room.elapsedMs;
    s.calFailed = false;
  }
  toOwner(s, { phase: pc ? { st, pc } : fresh ? { st, fresh: true } : { st } });
}

/** A paused game can go on only with the desktop there and the phone tracking. */
const canResume = (s: State) => s.link.screenGoneMs() === null && s.link.status() === 'live';
/** The desktop's Resume (or standard sizes) also needs the player in view: else the next tick pauses again. */
const deskCanResume = (s: State) => canResume(s) && s.lostSince === null;

/** `calibrated`: it follows a T calibration (not standard sizes, nor an earlier calibration). */
function newGame(s: State, calibrated: boolean) {
  const mode = s.opts.mode;
  const seq = sequence(mode, ++s.seed + Math.floor(s.startedAt % 100_000));
  let A = 0;
  const sils: Sil[] = seq.map((pose, i) => {
    const pace = paceFor(i, s.budget);
    A += pace.gap;
    return { pose, targets: targetsFor(POSES[pose]!, mode)!, A, pace, samples: [], decided: false, late: 0 };
  });
  s.needT = false;
  s.game = {
    mode,
    budget: s.budget,
    sils,
    next: 0,
    score: 0,
    streak: 0,
    counts: { perfect: 0, good: 0, miss: 0 },
    pauses: 0,
    calibrations: calibrated ? 1 : 0,
    standard: !!s.cal?.standard,
    startedAt: s.room.elapsedMs,
    now: 0,
  };
  countdown(s, true);
}

/** `fresh`: a new game's first countdown (not a resume). */
function countdown(s: State, fresh = false) {
  s.countUntil = s.room.elapsedMs + COUNTDOWN_MS;
  s.clock = null;
  setState(s, 'count', undefined, fresh);
}

function pause(s: State, cause: PauseCause) {
  const g = s.game;
  if (!g || (s.st !== 'play' && s.st !== 'count')) return;
  if (s.st === 'play') {
    // A pause takes the silhouette in flight back: it starts its approach again after the countdown.
    const cur = g.sils[g.next];
    if (cur && g.now > cur.A - cur.pace.visible) {
      const shift = g.now + cur.pace.visible - cur.A;
      for (let k = g.next; k < g.sils.length; k++) g.sils[k]!.A += shift;
      cur.samples = [];
    }
  }
  g.pauses++;
  s.clock = null;
  setState(s, 'paused', cause);
}

function gameResult(s: State, g: Game): GameResult {
  return {
    mode: g.mode,
    seconds: Math.round((s.room.elapsedMs - g.startedAt) / 1000),
    score: g.score,
    max: maxScore(g.sils.length),
    ...g.counts,
    pauses: g.pauses,
    calibrations: g.calibrations,
    budget: g.budget,
    standard: g.standard,
    late: g.sils.map((x) => x.late),
  };
}

function endGame(s: State) {
  const g = s.game;
  if (!g || !inGame(s.st)) return;
  const result = gameResult(s, g);
  s.games.push(result);
  s.clock = null;
  setState(s, 'over');
  toOwner(s, { over: result });
}

function decide(s: State, g: Game, sil: Sil) {
  const from = sil.A - sil.pace.window;
  const to = sil.A + GRACE_MS;
  const hold = bestHold(sil.samples, from, to);
  const grade = gradeOf(hold);
  const points = pointsFor(grade, g.streak);
  g.streak = grade === 'miss' ? 0 : g.streak + 1;
  g.score += points;
  g.counts[grade]++;
  sil.decided = true;
  const i = g.next++;
  const verdict: Verdict = {
    i,
    pose: sil.pose,
    grade,
    points,
    total: g.score,
    streak: g.streak,
    features: limbGrades(sil.samples, from, to, hold),
    hold: hold ? Math.round(hold.end - hold.start) : null,
    quality: hold ? Math.round(hold.quality * 100) / 100 : null,
    worst: hold?.worst ?? null,
    after: Math.round(g.now - sil.A),
  };
  sil.samples = [];
  toOwner(s, { verdict });
}

/** A new frame: tracking, the T, and scoring. `tc` is its capture time on the server's clock. */
function onFrame(s: State, f: { p: number; j: number[]; tc: number }) {
  const now = s.room.elapsedMs;
  s.lastFrameAt = now;
  const frame = unpack(f);
  const mode = s.game && inGame(s.st) ? s.game.mode : s.opts.mode;
  const tracked = f.p > 0 && isTracked(frame, mode);
  if (tracked) s.lostSince = null;
  else s.lostSince ??= now;

  if (readsT(s.st)) {
    if (s.st === 'over' && now - s.since < OVER_HOLD_MS) return;
    // Paused because the desktop left (or the phone isn't tracking): a T can't resume it yet.
    if (s.st === 'paused' && !canResume(s)) return;
    const cal = s.calibrator.feed(frame, f.tc);
    if (cal) {
      s.cal = cal;
      toScreens(s, { cal: { prop: cal.prop, tilt: Math.round(cal.tilt * 10) / 10 } });
      s.needT = false;
      if (s.st === 'paused' && s.game) {
        s.game.calibrations++;
        // Measured sizes from here on, whatever the game started with.
        s.game.standard = false;
        countdown(s);
      } else newGame(s, true);
    }
    return;
  }

  const g = s.game;
  if (s.st !== 'play' || !g || !s.clock || f.tc < s.clock.server0) return;
  const t = s.clock.game0 + (f.tc - s.clock.server0);
  const angles = features(frame, s.cal?.tilt ?? 0);
  for (let k = Math.max(0, g.next - 1); k < g.sils.length; k++) {
    const sil = g.sils[k]!;
    if (t < sil.A - sil.pace.window) break;
    if (t > sil.A + GRACE_MS) continue;
    if (sil.decided) sil.late++;
    else {
      const sc = scoreFrame(angles, sil.targets);
      sil.samples.push({ t, score: sc.score, match: sc.match, errors: sc.errors });
    }
    break;
  }
}

function command(s: State, c: Command) {
  const g = s.game;
  switch (c) {
    case 'start':
    case 'new':
      if (s.link.status() !== 'live' || inGame(s.st)) return;
      if (s.cal) newGame(s, false);
      else setState(s, 'calib');
      return;
    case 'pause':
      pause(s, 'desk');
      return;
    case 'resume':
      if (s.st === 'paused' && g && !s.needT && deskCanResume(s)) countdown(s);
      return;
    case 'recalibrate':
      if (s.st === 'play' || s.st === 'count' || s.st === 'paused') {
        s.needT = true;
        if (s.st !== 'paused') pause(s, 'desk');
      } else if (s.st === 'lobby' || s.st === 'over' || s.st === 'calib') setState(s, 'calib');
      return;
    case 'end':
      endGame(s);
      return;
    case 'standard':
      s.cal = STANDARD_CAL;
      toScreens(s, { cal: { prop: STANDARD_CAL.prop, tilt: 0, standard: true } });
      if (s.st === 'calib' || s.st === 'over') {
        if (s.link.status() === 'live') newGame(s, false);
      } else if (s.st === 'paused' && g) {
        g.standard = true;
        s.needT = false;
        if (deskCanResume(s)) countdown(s);
      }
  }
}

export default defineGame<State, ServerEvent, Snapshot>({
  tickHz: TICK_HZ,
  maxPlayers: 3,
  maxSeatsPerUser: 2,
  init: (room) => ({
    room,
    link: new PhoneLink(room),
    startedAt: Date.now(),
    opts: { ...DEFAULT_OPTS },
    run: 0,
    budget: DEFAULT_BUDGET_MS,
    st: 'lobby',
    pc: undefined,
    cal: null,
    calibrator: new TCalibrator(DEFAULT_OPTS.mode),
    calStartedAt: 0,
    calFailed: false,
    needT: false,
    game: null,
    seed: 0,
    countUntil: 0,
    since: 0,
    clock: null,
    lostSince: null,
    lastFrameAt: 0,
    games: [],
    summary: null,
  }),
  onJoin: (s, p) => {
    if (!s.link.join(p)) return;
    // A desktop that comes back finds the game paused; the phone's new seat starts over.
    // The old feed's timers don't count against it: it is lost only once it goes quiet itself.
    if (s.link.isPhone(p)) {
      s.lostSince = null;
      s.lastFrameAt = s.room.elapsedMs;
    } else if (s.cal && s.link.isScreen(p)) {
      // A desktop that reloads draws the silhouettes at the player's sizes again.
      s.room.send(p.id, { cal: { prop: s.cal.prop, tilt: Math.round(s.cal.tilt * 10) / 10, ...(s.cal.standard ? { standard: true } : {}), again: true } });
    }
  },
  onLeave: (s, p) => s.link.leave(p),
  onInput: (s, p, input) => {
    const f = s.link.input(p, input);
    if (f) onFrame(s, f);
  },
  onEvent: (s, p, event) => {
    if (s.link.event(p, event)) return;
    const e = event as Record<string, unknown>;
    if ('game' in e) {
      if (COMMANDS.includes(e.game as Command)) command(s, e.game as Command);
    } else if ('budget' in e) {
      if (validBudget(e.budget)) s.budget = e.budget;
    } else if ('opts' in e) {
      const o = validOpts(e.opts);
      if (!o) return;
      // The mode is the game's: it changes only between games.
      if (o.mode && o.mode !== s.opts.mode) {
        if (inGame(s.st)) delete o.mode;
        else {
          s.calibrator = new TCalibrator(o.mode);
          s.cal = null;
          s.opts = { ...s.opts, ...o };
          if (s.st === 'over' || s.st === 'calib') setState(s, 'calib');
          return;
        }
      }
      s.opts = { ...s.opts, ...o };
    } else if ('restart' in e) {
      if (e.restart === true) s.run++;
    } else if ('summary' in e) {
      const sum = validSummary(e.summary);
      if (sum) s.summary = sum;
    }
  },
  tick: (s) => {
    const now = s.room.elapsedMs;
    const gone = s.link.screenGoneMs();
    if (gone !== null && gone >= SCREEN_GONE_END_MS) {
      endGame(s);
      s.room.end(results(s));
      return;
    }
    const live = s.link.status() === 'live';
    if (s.lostSince === null && now - s.lastFrameAt > STALE_LOST_MS) s.lostSince = s.lastFrameAt;
    switch (s.st) {
      case 'lobby':
        if (live) setState(s, 'calib');
        return;
      case 'calib':
        if (!s.calFailed && now - s.calStartedAt >= CAL_GIVE_UP_MS) {
          s.calFailed = true;
          const why = s.calibrator.mostFrequent;
          toOwner(s, { phase: why ? { st: 'calib', fail: true, why } : { st: 'calib', fail: true } });
        }
        return;
      case 'count':
      case 'play': {
        if (gone !== null) return pause(s, 'screen');
        if (!live) return pause(s, 'phone');
        if (s.lostSince !== null && now - s.lostSince >= LOST_PAUSE_MS) return pause(s, 'lost');
        const g = s.game!;
        if (s.st === 'count') {
          if (now >= s.countUntil) {
            s.clock = { server0: now, game0: g.now };
            setState(s, 'play');
          }
          return;
        }
        g.now = s.clock!.game0 + (now - s.clock!.server0);
        const sil = g.sils[g.next];
        // While tracking is lost, wait: it either comes back (and the frames count) or the game pauses.
        if (sil && g.now >= sil.A + decideAfter(g.budget) && s.lostSince === null) decide(s, g, sil);
        if (g.next >= g.sils.length) endGame(s);
        return;
      }
      case 'paused':
        if (s.lostSince !== null && now - s.lostSince >= QUIT_AWAY_MS) endGame(s);
        return;
      case 'over':
        return;
    }
  },
  snapshot: (s, p): Snapshot => {
    const t = Math.round(s.room.elapsedMs);
    if (!s.link.mine(p)) return { t, refused: true };
    const ph = s.link.status();
    const g = s.game;
    const visible = (g?.sils ?? []).slice(g?.next ?? 0, (g?.next ?? 0) + 2).filter((x) => g!.now >= x.A - x.pace.visible && inGame(s.st));
    const cd = s.st === 'count' ? Math.max(0, s.countUntil - s.room.elapsedMs) : undefined;
    if (s.link.isPhone(p)) {
      const next = visible[0];
      return {
        t,
        ph,
        opts: s.opts,
        run: s.run,
        g: { st: s.st, sc: g?.score ?? 0, ...(cd !== undefined ? { cd: Math.round(cd) } : {}), ...(s.pc ? { pc: s.pc } : {}), ...(next ? { next: [next.pose, Math.round(next.A - g!.now), g!.sils.indexOf(next)] as [number, number, number] } : {}) },
      };
    }
    const view: GameView = { st: s.st, i: g?.next ?? 0, n: g?.sils.length ?? GAME_LENGTH, sc: g?.score ?? 0, sk: g?.streak ?? 0, b: g && inGame(s.st) ? g.budget : s.budget };
    if (visible.length) view.sil = visible.map((x) => [x.pose, Math.round(x.A - g!.now), x.pace.visible]);
    if (readsT(s.st)) {
      const why = s.calibrator.why;
      view.cal = { p: Math.round(s.calibrator.progress * 100) / 100, ...(why ? { why: why.check, ...(why.joint ? { j: why.joint } : {}) } : {}), ...(s.st === 'calib' && s.calFailed ? { fail: true as const } : {}) };
    }
    if (cd !== undefined) view.cd = Math.round(cd);
    if (s.pc) view.pc = s.pc;
    if (s.cal?.standard) view.std = true;
    const late = g ? g.sils.reduce((n, x) => n + x.late, 0) : 0;
    if (late) view.lt = late;
    if (s.needT && s.st === 'paused') view.rc = true;
    const snap: Snapshot = { t, ph, opts: s.opts, g: view };
    const f = s.link.liveFrame();
    if (f) snap.f = f;
    const msg = s.link.message();
    if (msg) snap.msg = msg;
    return snap;
  },
  results: (s) => results(s),
});

function results(s: State): Results | undefined {
  // A game still running when the room ends (Leave, idle, the hour) is kept as it stands.
  const games = s.game && inGame(s.st) ? [...s.games, gameResult(s, s.game)] : s.games;
  if (!games.length && !s.summary) return undefined;
  return { v: 1, startedAt: s.startedAt, games: games.slice(-20), telemetry: s.summary };
}

/** For tests: the features a mode scores, in the verdict's order. */
export const verdictFeatures = (mode: BodyMode) => MODE_FEATURES[mode];
