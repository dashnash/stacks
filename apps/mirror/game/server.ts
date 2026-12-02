/**
 * Mirror's room (`docs/specs/179-mirror.md`): the desktop (`screen`) and the phone (`phone`) of one
 * person. The phone sends one packed frame per input; the server keeps the newest and puts it in
 * the screen's snapshot every tick. It also answers pings with its clock (for the latency), relays
 * the phone's stats to the screen and the screen's settings to the phone. Nobody else's seat gets
 * anything: the room belongs to whoever joined first (the desktop that created it).
 */
import { defineGame, type GamePlayer, type GameRoom } from '@stacks/game-server';
import {
  AWAY_MS,
  DEFAULT_OPTS,
  DEVICE,
  PHONE_STATUSES,
  SCREEN_GONE_END_MS,
  TICK_HZ,
  type Opts,
  type PhoneStats,
  type PhoneStatus,
  type Results,
  type RunSummary,
  type ServerEvent,
  type Snapshot,
  type WireFrame,
} from './protocol';
import { validInput } from './wire';

export interface State {
  room: GameRoom<ServerEvent>;
  startedAt: number;
  /** The user who owns the room (the first to join). */
  owner: string | null;
  /** The owner's phone seat, once it has joined. */
  phone: string | null;
  frame: WireFrame | null;
  /** What the phone last said about itself, and when we last heard from it at all. */
  reported: Exclude<PhoneStatus, 'none' | 'away'> | null;
  msg: string | undefined;
  heardAt: number;
  opts: Opts;
  run: number;
  summary: RunSummary | null;
  /** When the owner's last screen seat went (null while one is here). */
  screenGoneAt: number | null;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const mine = (s: State, p: GamePlayer) => s.owner !== null && p.userId === s.owner;

/** The phone's status as the screen sees it. */
export function phoneStatus(s: State): PhoneStatus {
  if (!s.phone) return 'none';
  if (s.room.elapsedMs - s.heardAt > AWAY_MS) return 'away';
  return s.reported ?? 'starting';
}

function validOpts(v: unknown): Partial<Opts> | null {
  if (!isObj(v)) return null;
  const out: Partial<Opts> = {};
  if (v.mode !== undefined) {
    if (v.mode !== 'upper' && v.mode !== 'full') return null;
    out.mode = v.mode;
  }
  if (v.outline !== undefined) {
    if (typeof v.outline !== 'boolean') return null;
    out.outline = v.outline;
  }
  if (v.preview !== undefined) {
    if (v.preview !== 'inset' && v.preview !== 'full') return null;
    out.preview = v.preview;
  }
  return out;
}

const pairList = (v: unknown, second: (x: unknown) => boolean) => Array.isArray(v) && v.length <= 200 && v.every((x) => Array.isArray(x) && x.length === 2 && fin(x[0]) && second(x[1]));
const nullable = (v: unknown) => v === null || fin(v);

function validSummary(v: unknown): RunSummary | null {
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

const pair = (v: unknown) => isObj(v) && nullable(v.p50) && nullable(v.p95);
const STATES = ['running', 'paused', 'interrupted'];
const THERMAL = ['nominal', 'fair', 'serious', 'critical'];

/** Stats are relayed to the screen, which reads every field: only the full shape, of modest size, goes through. */
function validStats(v: unknown): PhoneStats | null {
  if (!isObj(v) || !STATES.includes(v.state as string) || !THERMAL.includes(v.thermal as string) || typeof v.outline !== 'boolean') return null;
  if (![v.hz, v.level, v.captured, v.processed, v.tracked, v.page].every(fin) || !nullable(v.bound) || !nullable(v.rtt)) return null;
  if (!pair(v.latency) || !pair(v.vision) || !isObj(v.drops) || !Object.values(v.drops).every(fin)) return null;
  if (v.app !== undefined && (typeof v.app !== 'string' || v.app.length > 32)) return null;
  if (JSON.stringify(v).length > 1500) return null;
  return v as unknown as PhoneStats;
}

export default defineGame<State, ServerEvent, Snapshot>({
  tickHz: TICK_HZ,
  maxPlayers: 3,
  maxSeatsPerUser: 2,
  // One input per camera frame (≤ 30/s); the runtime's default 60/s leaves room.
  init: (room) => ({
    room,
    startedAt: Date.now(),
    owner: null,
    phone: null,
    frame: null,
    reported: null,
    msg: undefined,
    heardAt: 0,
    opts: { ...DEFAULT_OPTS },
    run: 0,
    summary: null,
    screenGoneAt: null,
  }),
  onJoin: (s, p) => {
    if (s.owner === null) s.owner = p.userId;
    if (!mine(s, p)) {
      s.room.send(p.id, { notYours: true });
      return;
    }
    if (p.device === DEVICE.screen) s.screenGoneAt = null;
    if (p.device === DEVICE.phone) {
      // A new phone (or the same one rejoining after its seat was let go) starts over.
      s.phone = p.id;
      s.frame = null;
      s.reported = null;
      s.msg = undefined;
      s.heardAt = s.room.elapsedMs;
    }
  },
  onLeave: (s, p) => {
    if (mine(s, p) && p.device === DEVICE.screen) s.screenGoneAt = s.room.elapsedMs;
    if (p.id === s.phone) {
      s.phone = null;
      s.frame = null;
      s.reported = null;
      s.msg = undefined;
    }
  },
  onInput: (s, p, input) => {
    if (p.id !== s.phone || !validInput(input)) return;
    s.heardAt = s.room.elapsedMs;
    // A new stream starts from 0; otherwise keep only newer frames (inputs may arrive out of order).
    if (s.frame && input.s <= s.frame.s && input.s !== 0) return;
    s.frame = { ...input, at: Math.round(s.room.elapsedMs * 10) / 10 };
  },
  onEvent: (s, p, event) => {
    if (!isObj(event) || !mine(s, p)) return;
    // Both seats ping: answer at once with the server's live clock.
    if ('ping' in event) {
      if (fin(event.ping)) s.room.send(p.id, { pong: { c: event.ping, s: s.room.elapsedMs } });
      if (p.id === s.phone) s.heardAt = s.room.elapsedMs;
      return;
    }
    if (p.id === s.phone) {
      s.heardAt = s.room.elapsedMs;
      if ('status' in event) {
        const st = event.status;
        if (typeof st !== 'string' || !PHONE_STATUSES.includes(st as PhoneStatus) || st === 'none' || st === 'away') return;
        s.reported = st as State['reported'];
        s.msg = typeof event.message === 'string' ? event.message.slice(0, 200) : undefined;
        if (st !== 'live') s.frame = null;
      } else if ('stats' in event) {
        const stats = validStats(event.stats);
        if (!stats) return;
        for (const seat of s.room.players) if (mine(s, seat) && seat.device === DEVICE.screen) s.room.send(seat.id, { stats });
      }
      return;
    }
    if (p.device !== DEVICE.screen) return;
    if ('opts' in event) {
      const o = validOpts(event.opts);
      if (o) s.opts = { ...s.opts, ...o };
    } else if ('restart' in event) {
      if (event.restart === true) s.run++;
    } else if ('summary' in event) {
      const sum = validSummary(event.summary);
      if (sum) s.summary = sum;
    }
  },
  // Nobody is watching: end the room (its summary is kept) rather than let the phone hold it open.
  tick: (s) => {
    if (s.screenGoneAt !== null && s.room.elapsedMs - s.screenGoneAt >= SCREEN_GONE_END_MS) {
      s.screenGoneAt = null;
      s.room.end(s.summary ? { v: 1, startedAt: s.startedAt, ...s.summary } : undefined);
    }
  },
  snapshot: (s, p): Snapshot => {
    const t = Math.round(s.room.elapsedMs);
    if (!mine(s, p)) return { t, refused: true };
    const ph = phoneStatus(s);
    if (p.device === DEVICE.phone) return { t, ph, opts: s.opts, run: s.run };
    const snap: Snapshot = { t, ph, opts: s.opts };
    if (s.frame && ph === 'live') snap.f = s.frame;
    if (s.msg && (ph === 'failed' || ph === 'forbidden')) snap.msg = s.msg;
    return snap;
  },
  results: (s): Results | undefined => (s.summary ? { v: 1, startedAt: s.startedAt, ...s.summary } : undefined),
});
