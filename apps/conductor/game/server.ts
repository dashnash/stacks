/**
 * Conductor's room (`docs/specs/198-conductor.md`, "What runs where"): it relays. `PhoneLink`
 * (`@stacks/body-room`) pairs the desktop (`screen`) and the phone (`phone`) of one person, keeps the
 * newest frame, answers pings and refuses anyone else's seat. On top: the screen's settings go to the
 * phone, the music's state (which the desktop owns) goes to the phone's snapshot, and the desktop's
 * results become the room's.
 */
import { defineGame, type GameRoom } from '@stacks/game-server';
import { DEFAULT_OPTS, DEVICE, PhoneLink, SCREEN_GONE_END_MS, validOpts, type BodyOpts } from '@stacks/body-room';
import { TICK_HZ, validConduct, validResults, type Conduct, type ConductResults, type Results, type ServerEvent, type Snapshot } from './protocol';

export interface State {
  room: GameRoom<ServerEvent>;
  link: PhoneLink;
  startedAt: number;
  opts: BodyOpts;
  run: number;
  g: Conduct;
  results: ConductResults | null;
}

const results = (s: State): Results | undefined => (s.results ? { v: 1, startedAt: s.startedAt, ...s.results } : undefined);

export default defineGame<State, ServerEvent, Snapshot>({
  tickHz: TICK_HZ,
  maxPlayers: 3,
  maxSeatsPerUser: 2,
  init: (room) => ({ room, link: new PhoneLink(room), startedAt: Date.now(), opts: { ...DEFAULT_OPTS }, run: 0, g: { st: 'ready', piece: 0, sec: 0 }, results: null }),
  onJoin: (s, p) => {
    s.link.join(p);
  },
  onLeave: (s, p) => s.link.leave(p),
  onInput: (s, p, input) => {
    s.link.input(p, input);
  },
  onEvent: (s, p, event) => {
    // The link takes pings, the phone's status and stats, and anyone else's seat; the rest is the owner's screen's.
    if (s.link.event(p, event)) return;
    const e = event as Record<string, unknown>;
    if ('opts' in e) {
      const o = validOpts(e.opts);
      if (o) s.opts = { ...s.opts, ...o };
    } else if ('restart' in e) {
      if (e.restart === true) s.run++;
    } else if ('conduct' in e) {
      const g = validConduct(e.conduct);
      if (g) s.g = g;
    } else if ('results' in e) {
      const r = validResults(e.results);
      if (r) s.results = r;
      // End: the results and the ending in one message, so they can't arrive out of order.
      if (e.end === true) s.room.end(results(s));
    }
  },
  // Nobody is watching: end the room (its results are kept) rather than let the phone hold it open.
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
    if (p.device === DEVICE.phone) return { t, ph, opts: s.opts, run: s.run, g: s.g };
    const snap: Snapshot = { t, ph, opts: s.opts };
    const f = s.link.liveFrame();
    if (f) snap.f = f;
    const msg = s.link.message();
    if (msg) snap.msg = msg;
    return snap;
  },
  results,
});
