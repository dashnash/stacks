import {
  GameHost,
  LocalLinkHost,
  type AdmitResult,
  type GameDefinition,
  type GamePlayer,
  type LinkHello,
  type LocalLinkStats,
  type PlayerConnection,
  type PlayerInfo,
  type PlayerLink,
  type ServerEvent,
  type StateMessage,
} from '@stacks/game-server';
import { DEFAULT_DEVICE, fixtureUserId, seatId } from '@stacks/api';
import { FrameReader, Outbox, readControl } from '@stacks/native';

export interface PlayGameOptions {
  roomId?: string;
  /** The manifest's ceiling. Default 8. */
  maxPlayers?: number;
  /** Default 10. */
  idleMinutes?: number;
  /** Default 2. */
  maxHours?: number;
  /**
   * `local`: every player reaches the game over a pretend Bluetooth link (#177): the real frames,
   * pacing, snapshot cap and hello/resume, through the same `LocalLinkHost` a screen host uses.
   * Default `webrtc` (messages handed straight to the game).
   */
  transport?: 'webrtc' | 'local';
  /** `local`: the largest frame, header included. Default 182 (an ATT MTU of 185). */
  mtu?: number;
  /** `local`: the link's speed each way, kilobits per second. Default: as fast as the game sends. */
  linkKbps?: number;
  /** `local`: snapshots per second to each player. Default 15. */
  snapshotHz?: number;
}

/** A fake player in a {@link playGame} room: what the server sent them, and ways to act. */
export interface TestPlayer<V = unknown> {
  /** The seat id: the user id, or `<userId>~<device>` for a join with a device. */
  readonly id: string;
  readonly userId: string;
  readonly device: string;
  readonly name: string;
  /** Every snapshot received, oldest first (`state` is the latest). */
  readonly states: V[];
  readonly state: V | undefined;
  /** Tick number of the latest snapshot. */
  readonly tick: number;
  /** Game events received (`room.broadcast` / `room.send`), oldest first. */
  readonly events: unknown[];
  /** The roster as last told. */
  readonly roster: PlayerInfo[];
  /** Set on (re)connect: `rejoined` is true when the slot was kept. */
  readonly welcome: { you: PlayerInfo; players: PlayerInfo[]; tickHz: number; rejoined: boolean } | undefined;
  /** "Game over", once received. */
  readonly over: { reason: string; results?: unknown } | undefined;
  /** Whether the server closed this connection. */
  readonly closed: boolean;
  /** Send input (the unreliable path). */
  input(input: unknown): void;
  /** Send an event (the reliable path). */
  event(event: unknown): void;
  /** Ping; resolves nothing, see `pongs`. */
  ping(stamp: number): void;
  readonly pongs: number[];
  /** Leave for good (`onLeave` runs now). */
  leave(): void;
  /** Lose the connection (the slot is kept for 20 s). */
  drop(): void;
  /** Connect again as the same person and device (the same seat). */
  rejoin(): void;
  /** Send raw text on a channel (to test what a hand-made client could send). */
  raw(channel: 'state' | 'events', text: string): void;
  /** `local`: the app went to the background (the seat's 20 s grace starts) / came back. */
  pause(): void;
  unpause(): void;
  /** `local`: the host's view of this player's link (inputs and snapshots per second, drops). */
  readonly link: { status: string; refusal: string | null; stats: LocalLinkStats } | null;
}

/**
 * Run a `defineGame` in memory with fake players and a fake clock:
 *
 *   const g = playGame(game);
 *   const ann = g.join('ann@test.dev');
 *   const annsPhone = g.join('ann@test.dev', { device: 'gun' });   // a second seat for Ann
 *   ann.input({ x: 0.5, y: 0.5 });
 *   g.advance(1000);                 // one second of ticks
 *   expect(ann.state).toMatchObject({ … });
 */
export function playGame<S, E, V>(game: GameDefinition<S, E, V>, opts: PlayGameOptions = {}) {
  let now = 0;
  let ended: { reason: string; results?: unknown } | undefined;
  const gone: GamePlayer[] = [];
  const logs: string[] = [];
  /** Local links by seat: the room tells them when their seat is let go. */
  const localLinks = new Map<string, PlayerLink>();
  const host = new GameHost(game, {
    roomId: opts.roomId ?? 'test-room',
    now: () => now,
    maxPlayers: opts.maxPlayers ?? 8,
    idleMs: (opts.idleMinutes ?? 10) * 60_000,
    maxMs: (opts.maxHours ?? 2) * 3_600_000,
    onEnd: (end) => (ended = end),
    onPlayerGone: (p) => {
      gone.push(p);
      // As RoomServer does for a link that came without signaling: "game over" (left), then close.
      const l = localLinks.get(p.id);
      if (l) {
        l.event(JSON.stringify({ over: { reason: 'left' } }));
        l.close();
      }
    },
    log: (message, detail) => logs.push(detail === undefined ? message : `${message}: ${String(detail)}`),
  });
  const stepMs = 1000 / host.tickHz;
  const local = opts.transport === 'local';
  const throttled = !!opts.linkKbps;
  const timers: { at: number; fn: () => void }[] = [];
  const later = (ms: number, fn: () => void) => void timers.push({ at: now + ms, fn });
  const runTimers = () => {
    timers.sort((a, b) => a.at - b.at);
    while (timers.length && timers[0]!.at <= now) timers.shift()!.fn();
  };
  /** Links that move frames on every step (local transport). */
  const pipes = new Set<{ step(dtMs: number): void }>();

  /**
   * A pretend Bluetooth link for one player: the phone's end (frames, hello with a test ticket,
   * the resume token) and the host's `LocalLinkHost`, with frames moved at `linkKbps` on each step.
   */
  function localLink(person: GamePlayer, player: Pick<PlayerLink, 'state' | 'event'>, onClosed: () => void) {
    const frameBytes = opts.mtu ?? 182;
    const bytesPerMs = opts.linkKbps ? (opts.linkKbps * 1000) / 8 / 1000 : Infinity;
    let resume: string | null = null;
    let up: Outbox | null = null;
    let reader: FrameReader | null = null;
    let budget = { up: 0, down: 0 };
    const admit = (hello: LinkHello, l: PlayerLink): AdmitResult => {
      if ('resume' in hello) {
        if (hello.resume !== `resume:${person.id}` || !host.players.some((p) => p.id === person.id)) return { refused: 'ticket' };
      } else if (hello.ticket !== `ticket:${person.id}`) return { refused: 'forged' };
      const r = host.connect(person, l);
      if ('refused' in r) return { refused: r.refused };
      localLinks.set(person.id, l);
      return { connection: r, player: person, resume: `resume:${person.id}` };
    };
    const linkHost = new LocalLinkHost({
      admit,
      now: () => now,
      later,
      ...(opts.snapshotHz !== undefined ? { snapshotHz: opts.snapshotHz } : {}),
      onReady: () => move(),
    });
    const connected = () => up !== null;
    /** Move frames both ways as far as the budget allows (all of them on an unthrottled link). */
    const move = () => {
      for (let guard = 0; guard < 10_000 && connected(); guard++) {
        let moved = false;
        if (budget.down > 0 || bytesPerMs === Infinity) {
          const f = linkHost.nextFrame();
          if (f) {
            budget.down -= f.length;
            reader?.push(f);
            moved = true;
          }
        }
        if (connected() && (budget.up > 0 || bytesPerMs === Infinity)) {
          const f = up!.next();
          if (f) {
            budget.up -= f.length;
            linkHost.onFrame(f);
            moved = true;
          }
        }
        if (!moved) break;
      }
    };
    const pipe = {
      step(dtMs: number) {
        if (!connected()) return;
        if (bytesPerMs !== Infinity) {
          budget = { up: Math.min(budget.up + bytesPerMs * dtMs, frameBytes * 8), down: Math.min(budget.down + bytesPerMs * dtMs, frameBytes * 8) };
        }
        move();
        linkHost.tick();
        // Keepalive from the phone, as the app sends it.
        if (connected() && !up!.pending) up!.push('control', JSON.stringify({ k: 1 }));
        move();
      },
    };
    const disconnect = () => {
      if (!connected()) return;
      up = null;
      reader = null;
      pipes.delete(pipe);
      linkHost.detach('disconnected');
    };
    return {
      host: linkHost,
      connect() {
        disconnect();
        up = new Outbox(frameBytes);
        budget = { up: 0, down: 0 };
        reader = new FrameReader({
          onMessage: (ch, text) => {
            if (ch === 'state') return player.state(text);
            if (ch === 'event') return player.event(text);
            const c = readControl(text);
            if (c && 'resume' in c && typeof c.resume === 'string') resume = c.resume;
            if (c && 'refused' in c && c.refused === 'ticket' && resume) {
              // As nativeLocalLink: the seat behind the resume is gone, so join again with the ticket.
              resume = null;
              up?.push('control', JSON.stringify({ hello: { ticket: `ticket:${person.id}` } }));
            }
          },
          onBroken: () => disconnect(),
        });
        pipes.add(pipe);
        linkHost.attach(frameBytes, () => {
          disconnect();
          onClosed();
        });
        up.push('control', JSON.stringify({ hello: resume ? { resume } : { ticket: `ticket:${person.id}` } }));
        move();
      },
      send(ch: 'state' | 'event', text: string) {
        if (!up) return;
        if (ch === 'state') up.setState(text);
        else up.push('event', text);
        move();
      },
      control(msg: object) {
        if (!up) return;
        up.push('control', JSON.stringify(msg));
        move();
      },
      drop: disconnect,
    };
  }

  /**
   * Connect a seat: `who` is an email (or `{ id, name }` with a user id), `device` a label as the
   * app would pass to `useGameRoom` (default `default`: the seat id is then the user id).
   */
  function join(who: string | { id: string; name: string; device?: string }, opts: { device?: string } = {}): TestPlayer<V> {
    const userId = typeof who === 'string' ? fixtureUserId(who) : who.id;
    const name = typeof who === 'string' ? who.split('@')[0]! : who.name;
    const device = opts.device ?? (typeof who === 'string' ? undefined : who.device) ?? DEFAULT_DEVICE;
    const person: GamePlayer = { id: seatId(userId, device), userId, device, name };
    const seen = {
      states: [] as V[],
      tick: 0,
      events: [] as unknown[],
      roster: [] as PlayerInfo[],
      welcome: undefined as TestPlayer['welcome'],
      over: undefined as TestPlayer['over'],
      closed: false,
      pongs: [] as number[],
    };
    let connection: PlayerConnection | null = null;
    const link = {
      state: (json: string) => {
        const m = JSON.parse(json) as StateMessage;
        seen.states.push(m.s as V);
        seen.tick = m.n;
      },
      event: (json: string) => {
        const m = JSON.parse(json) as ServerEvent;
        if ('welcome' in m) {
          seen.welcome = m.welcome;
          seen.roster = m.welcome.players;
        } else if ('players' in m) seen.roster = m.players;
        else if ('event' in m) seen.events.push(m.event);
        else if ('pong' in m) seen.pongs.push(m.pong);
        else if ('over' in m) seen.over = m.over;
      },
    };
    let localPhone: ReturnType<typeof localLink> | null = null;
    const connect = () => {
      seen.closed = false;
      if (local) {
        // A link the room closed (left, or the seat let go) is done: a new one, as BleHost.addPhone does.
        if (!localPhone || localPhone.host.status === 'closed' || localPhone.host.status === 'refused') localPhone = localLink(person, link, () => (seen.closed = true));
        localPhone.connect();
        // On an unthrottled link the answer is already in; a throttled one says so in `link`.
        if (!throttled && localPhone.host.status === 'refused') throw new Error(`join refused: ${localPhone.host.refusal}`);
        return;
      }
      const mine = host.connect(person, {
        ...link,
        close: () => {
          seen.closed = true;
          if (connection === mine) connection = null;
        },
      });
      if ('refused' in mine) throw new Error(`join refused: ${mine.refused}`);
      connection = mine;
    };
    connect();
    return {
      id: person.id,
      userId: person.userId,
      device: person.device,
      name: person.name,
      get states() {
        return seen.states;
      },
      get state() {
        return seen.states.at(-1);
      },
      get tick() {
        return seen.tick;
      },
      get events() {
        return seen.events;
      },
      get roster() {
        return seen.roster;
      },
      get welcome() {
        return seen.welcome;
      },
      get over() {
        return seen.over;
      },
      get closed() {
        return seen.closed;
      },
      get pongs() {
        return seen.pongs;
      },
      input: (input) => (localPhone ? localPhone.send('state', JSON.stringify({ i: input })) : connection?.input(JSON.stringify({ i: input }))),
      event: (event) => (localPhone ? localPhone.send('event', JSON.stringify({ event })) : connection?.message(JSON.stringify({ event }))),
      ping: (stamp) => (localPhone ? localPhone.send('event', JSON.stringify({ ping: stamp })) : connection?.message(JSON.stringify({ ping: stamp }))),
      leave: () => (localPhone ? localPhone.send('event', JSON.stringify({ leave: true })) : connection?.message(JSON.stringify({ leave: true }))),
      drop: () => {
        if (localPhone) return localPhone.drop();
        connection?.dropped();
        connection = null;
      },
      rejoin: connect,
      raw: (channel, text) => {
        if (localPhone) return localPhone.send(channel === 'state' ? 'state' : 'event', text);
        if (channel === 'state') connection?.input(text);
        else connection?.message(text);
      },
      pause: () => localPhone?.control({ pause: true }),
      unpause: () => localPhone?.control({ pause: false }),
      get link() {
        return localPhone ? { status: localPhone.host.status, refusal: localPhone.host.refusal, stats: localPhone.host.stats } : null;
      },
    };
  }

  return {
    host,
    join,
    /** Let `ms` of game time pass, one tick at a time (as the server's timer would). */
    advance(ms: number) {
      const end = now + ms;
      while (now + stepMs <= end + 1e-9 && !ended) {
        now += stepMs;
        host.advance();
        for (const p of [...pipes]) p.step(stepMs);
        runTimers();
      }
      if (!ended && now < end) {
        const dt = end - now;
        now = end;
        host.advance();
        for (const p of [...pipes]) p.step(dt);
        runTimers();
      }
      // Over: what the links still hold (the final `over`) reaches the phones, however slow the link.
      if (ended) for (let i = 0; i < 200 && pipes.size; i++) for (const p of [...pipes]) p.step(stepMs);
    },
    /** The server freezes for `ms`, then its timer fires once (to test the catch-up cap). */
    stall(ms: number) {
      now += ms;
      host.advance();
    },
    /** How the room ended, once it has. */
    get ended() {
      return ended;
    },
    /** Players whose slot was freed, in order. */
    gone,
    /** What the host logged (callbacks that threw, oversized snapshots). */
    logs,
    get now() {
      return now;
    },
  };
}
