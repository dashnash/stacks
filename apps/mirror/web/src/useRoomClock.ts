import { useEffect, useRef } from 'react';
import { ClockSync, PING_EVERY_MS, PING_FAST } from '../../game/clock';
import type { ClientEvent } from '../../game/protocol';

export const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * This page's clock against the room server's: pings five times 200 ms apart once live, then once a
 * second (`game/clock.ts`). Pass pongs to `onPong`.
 */
export function useRoomClock(live: boolean, sendEvent: (e: ClientEvent) => boolean) {
  const clock = useRef(new ClockSync()).current;
  const send = useRef(sendEvent);
  send.current = sendEvent;
  useEffect(() => {
    if (!live) return;
    let n = 0;
    let id: ReturnType<typeof setTimeout>;
    const ping = () => {
      send.current({ ping: now() });
      n++;
      id = setTimeout(ping, n < PING_FAST.count ? PING_FAST.everyMs : PING_EVERY_MS);
    };
    ping();
    return () => clearTimeout(id);
  }, [live]);
  const onPong = (p: { c: number; s: number }) => clock.add(p.c, p.s, now());
  return { clock, onPong };
}
