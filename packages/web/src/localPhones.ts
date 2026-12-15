/**
 * Bluetooth phones on the screen that hosts a room (#177). The tab running the room's
 * `RoomServer` (the demo today, #176 part A's screen host later) registers its `BleHost` here, and
 * the screen's UI uses `useLocalPhones(roomId)` for an "Add phone" button and the phones' states.
 * A registry, so `@stacks/web` doesn't depend on `@stacks/game-server`.
 */
import { useCallback, useEffect, useState } from 'react';

/** One phone, as `BleHost` reports it (`LocalPhone` in `@stacks/game-server`). */
export interface LocalPhoneView {
  id: string;
  name: string;
  status: 'connecting' | 'live' | 'paused' | 'away' | 'lost' | 'refused' | 'closed';
  refusal: string | null;
  player: { id: string; userId: string; device: string; name: string } | null;
  stats: { inputsPerSec: number; snapshotsPerSec: number; dropped: number; mtu: number; upBytesPerSec: number; downBytesPerSec: number };
}

/** What a host registers: `BleHost` plus its support check. */
export interface LocalPhonesHost {
  readonly phones: LocalPhoneView[];
  subscribe(fn: () => void): () => void;
  /** From a click: the browser's chooser, then connect. Null when cancelled. */
  addPhone(): Promise<unknown>;
  /** `ok`, `no-api` (no Web Bluetooth here), `no-adapter`. */
  support(): Promise<'ok' | 'no-api' | 'no-adapter'>;
}

const hosts = new Map<string, LocalPhonesHost>();
const watchers = new Set<() => void>();
const changed = () => {
  for (const fn of [...watchers]) fn();
};

/** This tab hosts `roomId` and can take Bluetooth phones for it. Returns the unregister. */
export function registerLocalPhones(roomId: string, host: LocalPhonesHost): () => void {
  hosts.set(roomId, host);
  changed();
  return () => {
    if (hosts.get(roomId) !== host) return;
    hosts.delete(roomId);
    changed();
  };
}

/** The registered host for a room, if this tab hosts it. */
export function localPhonesHost(roomId: string): LocalPhonesHost | undefined {
  return hosts.get(roomId);
}

export interface LocalPhonesHandle {
  /**
   * `checking`, `ok`, `no-api` (Safari, Firefox, Linux: "Local needs Chrome or Edge on a Mac or
   * Windows"), `no-adapter` (no Bluetooth on this computer), `no-host` (this tab doesn't host the room).
   */
  support: 'checking' | 'ok' | 'no-api' | 'no-adapter' | 'no-host';
  phones: LocalPhoneView[];
  /** Call from a click. Resolves when the phone is connected (or the chooser was cancelled); rejects with why not. */
  addPhone(): Promise<void>;
}

/** The screen's Bluetooth phones for a room this tab hosts. */
export function useLocalPhones(roomId: string | null): LocalPhonesHandle {
  const [host, setHost] = useState(() => (roomId ? hosts.get(roomId) : undefined));
  const [support, setSupport] = useState<LocalPhonesHandle['support']>(host ? 'checking' : 'no-host');
  const [phones, setPhones] = useState<LocalPhoneView[]>(host?.phones ?? []);

  useEffect(() => {
    const look = () => setHost(roomId ? hosts.get(roomId) : undefined);
    look();
    watchers.add(look);
    return () => void watchers.delete(look);
  }, [roomId]);

  useEffect(() => {
    if (!host) {
      setSupport('no-host');
      setPhones([]);
      return;
    }
    let live = true;
    setSupport('checking');
    host.support().then(
      (s) => live && setSupport(s),
      () => live && setSupport('no-api'),
    );
    setPhones(host.phones);
    const off = host.subscribe(() => live && setPhones(host.phones));
    return () => {
      live = false;
      off();
    };
  }, [host]);

  const addPhone = useCallback(async () => {
    if (!host) throw new Error('This tab does not host the room');
    await host.addPhone();
  }, [host]);

  return { support, phones, addPhone };
}
