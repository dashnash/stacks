/**
 * Mirror's room (`docs/specs/179-mirror.md`): the desktop (`screen`) and the phone (`phone`) of one
 * person. `PhoneLink` (`@stacks/body-room`) does the pairing: it keeps the newest frame, answers
 * pings with the server's clock, relays the phone's stats to the screen and refuses anyone else's
 * seat. On top, the screen's settings go to the phone, and the run summary becomes the results.
 */
import { defineGame, type GameRoom } from '@stacks/game-server';
import { DEFAULT_OPTS, DEVICE, PhoneLink, SCREEN_GONE_END_MS, validOpts, type BodyOpts, type RunSummary } from '@stacks/body-room';
import { TICK_HZ, type Results, type ServerEvent, type Snapshot } from './protocol';

export interface State {
  room: GameRoom<ServerEvent>;
  link: PhoneLink;
  startedAt: number;
  opts: BodyOpts;
  run: number;
  summary: RunSummary | null;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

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

const results = (s: State): Results | undefined => (s.summary ? { v: 1, startedAt: s.startedAt, ...s.summary } : undefined);

export default defineGame<State, ServerEvent, Snapshot>({
  tickHz: TICK_HZ,
  maxPlayers: 3,
  maxSeatsPerUser: 2,
  // One input per camera frame (≤ 30/s); the runtime's default 60/s leaves room.
  init: (room) => ({ room, link: new PhoneLink(room), startedAt: Date.now(), opts: { ...DEFAULT_OPTS }, run: 0, summary: null }),
  onJoin: (s, p) => {
    s.link.join(p);
  },
  onLeave: (s, p) => s.link.leave(p),
  onInput: (s, p, input) => {
    s.link.input(p, input);
  },
  onEvent: (s, p, event) => {
    // The link takes pings, the phone's status and stats, and anyone else's seat; the rest is the screen's.
    if (s.link.event(p, event)) return;
    const e = event as Record<string, unknown>;
    if ('opts' in e) {
      const o = validOpts(e.opts);
      if (o) s.opts = { ...s.opts, ...o };
    } else if ('restart' in e) {
      if (e.restart === true) s.run++;
    } else if ('summary' in e) {
      const sum = validSummary(e.summary);
      if (sum) s.summary = sum;
    }
  },
  // Nobody is watching: end the room (its summary is kept) rather than let the phone hold it open.
  tick: (s) => {
    const gone = s.link.screenGoneMs();
    if (gone !== null && gone >= SCREEN_GONE_END_MS) {
      s.link.screenGoneAt = null;
      s.room.end(results(s));
    }
  },
  snapshot: (s, p): Snapshot => {
    const t = Math.round(s.room.elapsedMs);
    if (!s.link.mine(p)) return { t, refused: true };
    const ph = s.link.status();
    if (p.device === DEVICE.phone) return { t, ph, opts: s.opts, run: s.run };
    const snap: Snapshot = { t, ph, opts: s.opts };
    const f = s.link.liveFrame();
    if (f) snap.f = f;
    const msg = s.link.message();
    if (msg) snap.msg = msg;
    return snap;
  },
  results,
});
