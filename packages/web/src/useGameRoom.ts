import { useCallback, useEffect, useRef, useState } from 'react';
import { useOptionalStacks } from './auth';
import { GameRoomClient, hubSignaling, type GamePlayerInfo, type GameRoomSnapshot, type GameRoomStatus, type PeerLike, type StateMeta } from './gameRoom';
import { nativeLocalLink, type LocalLinkFactory } from './localLink';
import { realtimeHub } from './realtime';

export interface UseGameRoomOptions<S = unknown, E = unknown> {
  /**
   * Which of your devices this is (`screen`, `gun`; 1-16 lower-case letters, digits or `-`). One
   * seat per (you, device): the desktop screen and the phone controller of one person both play.
   * Leave it out for the usual one seat per person.
   */
  device?: string;
  /** The server's latest state for you, about `tickHz` times a second (raw: draw it, or feed `createStateBuffer`). */
  onState?: (state: S, meta: StateMeta) => void;
  /** An event from the game (reliable): a bump, "round over". */
  onEvent?: (event: E) => void;
  /**
   * `local`: reach the room over a Bluetooth link to the screen hosting it (#177), whatever the room
   * says. Rooms will say so themselves once they carry `host` (#176 part A); demos and tests use this.
   */
  host?: 'local';
  /** How a `local` room is reached. Default: the DashyHQ app's Bluetooth (`nativeLocalLink()`). */
  createLocalLink?: LocalLinkFactory;
}

export interface GameRoomHandle<I = unknown, E = unknown> {
  /**
   * `starting` (the server is coming up, up to a minute), `connecting`, `live`, `ended` (see `over`),
   * `offline` (signed out, no such room, full, too many of your devices, or you left: see `error`).
   */
  status: GameRoomStatus;
  /** Every seat in the room (one person on two devices is two entries, with the same `userId`). */
  players: GamePlayerInfo[];
  /** Your seat, with its `device`. */
  you: GamePlayerInfo | null;
  /** Send input on the unreliable channel (dropped unless live; at most ~60 a second count). */
  sendInput(input: I): void;
  /** Send an event on the reliable channel. False when the room isn't live. */
  sendEvent(event: E): boolean;
  /** Round trip to the server in ms, or null. */
  rttMs: number | null;
  /** Give up your place. */
  leave(): Promise<void>;
  over: GameRoomSnapshot['over'];
  error: string | null;
  /** `local` when the room is reached over Bluetooth (see `local` for what to show), else `webrtc`. */
  transport: GameRoomSnapshot['transport'];
  /** In a `local` room: the name to pick in the screen's chooser, and the link's state. */
  local: GameRoomSnapshot['local'];
}

const IDLE: GameRoomSnapshot = { status: 'offline', players: [], you: null, rttMs: null, over: null, error: null, transport: 'webrtc', local: null };
const defaultLocalLink = nativeLocalLink();

/**
 * Play in a game room (manifest module `gameServer`): joins, connects to the room's game server
 * over WebRTC, and reconnects (the server keeps your place for 20 s). With `roomId` null, or
 * signed out, it stays `offline`.
 */
export function useGameRoom<S = unknown, I = unknown, E = unknown>(roomId: string | null, opts: UseGameRoomOptions<S, E> = {}): GameRoomHandle<I, E> {
  const stacks = useOptionalStacks();
  const api = stacks?.api;
  const signedIn = stacks?.status === 'signedIn' && !!stacks.session;
  const who = stacks?.session ? `${stacks.session.user.id}:${stacks.session.role}` : '';
  const [snapshot, setSnapshot] = useState<GameRoomSnapshot>(signedIn && roomId ? { ...IDLE, status: 'starting' } : IDLE);
  const stateRef = useRef(opts.onState);
  stateRef.current = opts.onState;
  const eventRef = useRef(opts.onEvent);
  eventRef.current = opts.onEvent;
  const client = useRef<GameRoomClient | null>(null);
  const device = opts.device;
  const host = opts.host;
  const localRef = useRef(opts.createLocalLink);
  localRef.current = opts.createLocalLink;

  useEffect(() => {
    if (!api || !signedIn || !roomId) {
      setSnapshot(signedIn || !roomId ? IDLE : { ...IDLE, error: 'signed_out' });
      return;
    }
    setSnapshot({ ...IDLE, status: 'starting' });
    const room = new GameRoomClient({
      roomId,
      ...(device !== undefined ? { device } : {}),
      api,
      signaling: hubSignaling(realtimeHub(api), who),
      createPeer: (config) => api.openPeer(config) as PeerLike,
      onState: (state, meta) => stateRef.current?.(state as S, meta),
      onEvent: (event) => eventRef.current?.(event as E),
      onChange: setSnapshot,
      createLocalLink: (o) => (localRef.current ?? api.localLink ?? defaultLocalLink)(o),
      ...(host ? { host } : {}),
    });
    client.current = room;
    room.start();
    return () => {
      room.stop();
      if (client.current === room) client.current = null;
    };
  }, [api, signedIn, who, roomId, device, host]);

  const sendInput = useCallback((input: I) => client.current?.sendInput(input), []);
  const sendEvent = useCallback((event: E) => client.current?.sendEvent(event) ?? false, []);
  const leave = useCallback(async () => client.current?.leave(), []);

  return { status: snapshot.status, players: snapshot.players, you: snapshot.you, rttMs: snapshot.rttMs, over: snapshot.over, error: snapshot.error, transport: snapshot.transport, local: snapshot.local, sendInput, sendEvent, leave };
}
