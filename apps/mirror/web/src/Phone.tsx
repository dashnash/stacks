/**
 * The phone (device `phone`): `useBodyPhone` from `@stacks/body-room` joins the camera to the room.
 * It asks for the camera, runs `native.body` with the desktop's settings, and sends one packed frame
 * per camera frame, stamped with its capture time on the room server's clock. It reports its state,
 * so the desktop can explain what's wrong.
 */
import { useState } from 'react';
import { DEVICE, notYoursSays, type BodyOpts, type PhoneInput } from '@stacks/body-room';
import { useBodyPhone } from '@stacks/body-room/react';
import { useGameRoom } from '@stacks/web';
import { APP, type ClientEvent, type PhoneSnapshot, type ServerEvent, type Snapshot } from '../../game/protocol';

type Settings = { opts: BodyOpts; run: number };
// Snapshots come at the room's tick: keep the same object while nothing changed.
const same = (a: Settings | null, b: PhoneSnapshot) => !!a && a.run === b.run && a.opts.mode === b.opts.mode && a.opts.outline === b.opts.outline && a.opts.preview === b.opts.preview;

export function Phone({ roomId }: { roomId: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [notYours, setNotYours] = useState(false);
  const [copied, setCopied] = useState(false);
  const room = useGameRoom<Snapshot, PhoneInput, ClientEvent | ServerEvent>(notYours ? null : roomId, {
    device: DEVICE.phone,
    onState: (s) => {
      if ('refused' in s || !('run' in s)) return;
      const snap = s as PhoneSnapshot;
      setSettings((k) => (same(k, snap) ? k : { opts: snap.opts, run: snap.run }));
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
  const phone = useBodyPhone({ app: APP, live, sendEvent: room.sendEvent, sendInput: room.sendInput, settings });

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
    <section className="phone" aria-label="Phone" data-phone={status ?? 'none'}>
      <p className={`chip${live ? ' ok' : ''}`}>{live ? `Live · ${room.rttMs ?? '-'} ms` : room.status === 'ended' ? 'Room ended' : room.status === 'offline' ? `Offline${room.error ? ` (${room.error})` : ''}` : 'Connecting…'}</p>
      {status === 'live' || status === 'paused' ? (
        <>
          <h2>{status === 'paused' ? 'Paused' : 'Tracking'}</h2>
          <p className="muted">{settings?.opts.mode === 'full' ? 'Full body: step back until your feet show.' : 'Upper body: sit back until both hands show.'} Your screen draws you.</p>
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
