/**
 * The phone (device `phone`): `useBodyPhone` from `@stacks/body-room` does the camera, the tracking
 * and the frames. On top, the music's state in large type for anyone who glances at it; nobody needs
 * to touch it after propping it up. The phone never plays sound.
 */
import { useState } from 'react';
import { DEVICE, notYoursSays, type BodyOpts, type PhoneInput } from '@stacks/body-room';
import { useBodyPhone } from '@stacks/body-room/react';
import { useGameRoom } from '@stacks/web';
import { PIECES } from '../../game/music';
import { APP, type ClientEvent, type Conduct, type PhoneSnapshot, type ServerEvent, type Snapshot } from '../../game/protocol';

/** The prompt under the framing guide in the phone's own preview (≤ 120 characters). */
export const PROMPT = 'Raise both hands to begin. Step out of view to pause.';

type Settings = { opts: BodyOpts; run: number };
const same = (a: Settings | null, b: PhoneSnapshot) => !!a && a.run === b.run && a.opts.mode === b.opts.mode && a.opts.outline === b.opts.outline && a.opts.preview === b.opts.preview;

/** The music in large type. */
export function bigWords(g: Conduct | null): string {
  if (!g) return '';
  const piece = PIECES[g.piece]?.name ?? '';
  switch (g.st) {
    case 'ready':
      return 'Raise both hands';
    case 'playing':
      return `${piece} · ${g.sec + 1}/4`;
    case 'rest':
      return `Rest · ${piece}`;
    case 'paused':
      return 'Paused';
  }
}

export function Phone({ roomId, onSnapshot }: { roomId: string; onSnapshot?: (s: PhoneSnapshot) => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [g, setG] = useState<Conduct | null>(null);
  const [notYours, setNotYours] = useState(false);
  const [copied, setCopied] = useState(false);
  const room = useGameRoom<Snapshot, PhoneInput, ClientEvent | ServerEvent>(notYours ? null : roomId, {
    device: DEVICE.phone,
    onState: (s) => {
      if ('refused' in s || !('run' in s)) return;
      const snap = s as PhoneSnapshot;
      setSettings((k) => (same(k, snap) ? k : { opts: snap.opts, run: snap.run }));
      setG((old) => (old && old.st === snap.g.st && old.piece === snap.g.piece && old.sec === snap.g.sec ? old : snap.g));
      onSnapshot?.(snap);
    },
    onEvent: (e) => {
      const ev = e as ServerEvent;
      if ('pong' in ev) phone.onPong(ev.pong);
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
  const says = notYours ? notYoursSays(APP) : phone.says;
  return (
    <section className="phone" aria-label="Phone" data-phone={status ?? 'none'} data-music={g?.st ?? 'none'}>
      <p className={`chip${live ? ' ok' : ''}`}>{live ? `Live · ${room.rttMs ?? '-'} ms` : room.status === 'ended' ? 'Room ended' : room.status === 'offline' ? `Offline${room.error ? ` (${room.error})` : ''}` : 'Connecting…'}</p>
      {status === 'live' || status === 'paused' ? (
        <>
          <h2 className="huge" aria-live="polite">
            {status === 'paused' ? 'Paused' : bigWords(g)}
          </h2>
          <p className="muted small">
            {settings?.opts.mode === 'full' ? 'Standing: step back until your feet show.' : 'Seated: sit back until your raised hands stay in the picture.'} Prop the phone upright and leave it: the desktop plays the music.
          </p>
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
