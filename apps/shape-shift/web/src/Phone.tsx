/**
 * The phone (device `phone`): `useBodyPhone` from `@stacks/body-room` does the camera, the tracking
 * and the frames (Mirror's phone page). On top, the game's state in large type and the last grade,
 * for anyone who glances at it; after the first calibration nobody needs to touch it.
 */
import { useState } from 'react';
import { DEVICE, notYoursSays, type BodyOpts, type PhoneInput } from '@stacks/body-room';
import { useBodyPhone } from '@stacks/body-room/react';
import { useGameRoom } from '@stacks/web';
import { APP, type ClientEvent, type PhoneSnapshot, type ServerEvent, type Snapshot } from '../../game/protocol';
import type { Grade } from '../../game/score';

/** The prompt under the framing guide in the phone's own preview (≤ 120 characters). */
export const PROMPT = 'Hold a T to start. Step out of view to pause.';
const GRADE: Record<Grade, string> = { perfect: 'Perfect', good: 'Good', miss: 'Miss' };

type Settings = { opts: BodyOpts; run: number };
const same = (a: Settings | null, b: PhoneSnapshot) => !!a && a.run === b.run && a.opts.mode === b.opts.mode && a.opts.outline === b.opts.outline && a.opts.preview === b.opts.preview;

/** The game in large type. */
export function bigWords(g: PhoneSnapshot['g'] | null): string {
  if (!g) return '';
  switch (g.st) {
    case 'lobby':
    case 'calib':
      return 'Hold a T';
    case 'count':
      return String(Math.max(1, Math.ceil((g.cd ?? 0) / 1000)));
    case 'play':
      return String(g.sc);
    case 'paused':
      return g.pc === 'screen' ? 'The screen left' : 'Paused';
    case 'over':
      return `${g.sc} points`;
  }
}

export function Phone({ roomId, onSnapshot }: { roomId: string; onSnapshot?: (s: PhoneSnapshot) => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [g, setG] = useState<PhoneSnapshot['g'] | null>(null);
  const [last, setLast] = useState<Grade | null>(null);
  const [notYours, setNotYours] = useState(false);
  const [copied, setCopied] = useState(false);
  const room = useGameRoom<Snapshot, PhoneInput, ClientEvent | ServerEvent>(notYours ? null : roomId, {
    device: DEVICE.phone,
    onState: (s) => {
      if ('refused' in s || !('run' in s)) return;
      const snap = s as PhoneSnapshot;
      setSettings((k) => (same(k, snap) ? k : { opts: snap.opts, run: snap.run }));
      setG((old) => (old && old.st === snap.g.st && old.sc === snap.g.sc && old.pc === snap.g.pc && Math.ceil((old.cd ?? 0) / 1000) === Math.ceil((snap.g.cd ?? 0) / 1000) ? old : snap.g));
      onSnapshot?.(snap);
    },
    onEvent: (e) => {
      const ev = e as ServerEvent;
      if ('pong' in ev) phone.onPong(ev.pong);
      else if ('verdict' in ev) setLast(ev.verdict.grade);
      else if ('phase' in ev && ev.phase.st === 'count') setLast(null);
      else if ('notYours' in ev) {
        setNotYours(true);
        void room.leave();
      }
    },
  });
  const live = room.status === 'live';
  const phone = useBodyPhone({ app: APP, live, sendEvent: room.sendEvent, sendInput: room.sendInput, settings, prompt: PROMPT });

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const status = phone.status;
  const says = notYours ? notYoursSays(APP) : g?.st === 'paused' && g.pc === 'screen' ? 'The screen left: the game is paused, and ends in 60 s.' : phone.says;
  return (
    <section className="phone" aria-label="Phone" data-phone={status ?? 'none'} data-game={g?.st ?? 'none'}>
      <p className={`chip${live ? ' ok' : ''}`}>{live ? `Live · ${room.rttMs ?? '-'} ms` : room.status === 'ended' ? 'Room ended' : room.status === 'offline' ? `Offline${room.error ? ` (${room.error})` : ''}` : 'Connecting…'}</p>
      {status === 'live' || status === 'paused' ? (
        <>
          <h2 className="huge" aria-live="polite">
            {status === 'paused' ? 'Paused' : bigWords(g)}
          </h2>
          {last && <p className={`grade-line ${last}`}>{GRADE[last]}</p>}
          <p className="muted small">{settings?.opts.mode === 'full' ? 'Standing: step back until your feet show.' : 'Seated: sit back until both hands show.'} Prop the phone upright and leave it: the screen shows the game.</p>
          <button type="button" onClick={phone.stop}>
            Stop
          </button>
        </>
      ) : status === 'starting' ? (
        <h2>Starting the camera…</h2>
      ) : null}
      {says && (
        <p role="alert" className="ask">
          {says}
        </p>
      )}
      {status === 'unsupported' && (
        <button type="button" onClick={() => void copyLink()}>
          {copied ? 'Link copied' : 'Copy the link'}
        </button>
      )}
      {phone.canRestart && (
        <button type="button" className="primary" onClick={phone.startAgain}>
          Start again
        </button>
      )}
    </section>
  );
}
