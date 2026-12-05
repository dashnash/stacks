import { StrictMode, useEffect, useRef, useState, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { createDemo, DemoApp } from '@stacks/demo';
import { fakeBody, fakeGameKit, installFakeNative, type BodyMode, type ThermalState } from '@stacks/native';
import { useApi, useHashRoute, useStacks } from '@stacks/web';
import { App, demoOptions } from './demo/setup';
import { Phone } from './Phone';
import { keyAt, pointsFor, SCRIPT, type HandKey, type Key } from './clips';
import type { PhoneSnapshot } from '../../game/protocol';
import './styles.css';

/**
 * The demo is one page: the desktop on the left and a pretend iPhone on the right, as the same
 * persona (two seats: `screen` and `phone`), with the room running in the page. The phone's body
 * tracker is `fakeBody`, driven by the clips (`clips.ts`): synthetic movement only, no recording of a
 * real person. The script plays every gesture in turn. By hand (digits, so the desktop's keys stay
 * free): 1 both hands up, 2 arms down, 3 the right hand alone up, 4 a sweep, 5 hold still, 0 nobody,
 * A the script again; drag moves both hands. The sound starts only from a click (Turn on sound).
 */
const body = fakeBody({ wobble: false });
installFakeNative({ ...body.handlers, ...fakeGameKit() });
const HEAT: ThermalState[] = ['nominal', 'fair', 'serious', 'critical'];
let heat = 0;

const hk = (x: number, h: number): HandKey => ({ x, h });
/** Poses by hand, as one-key scripts (held), or a short move. */
const BY_HAND: Record<string, { name: string; keys: Key[] }> = {
  '1': { name: 'Both up', keys: [{ t: 0, L: hk(-0.4, 1.4), R: hk(0.4, 1.4) }, { t: 1, L: hk(-0.4, 1.4), R: hk(0.4, 1.4) }] },
  '2': { name: 'Arms down', keys: [{ t: 0, L: hk(-0.7, -1.7), R: hk(0.7, -1.7) }, { t: 1, L: hk(-0.7, -1.7), R: hk(0.7, -1.7) }] },
  '3': { name: 'Right hand up', keys: [{ t: 0, L: hk(-0.7, -1.7), R: hk(0.4, 1.4) }, { t: 1, L: hk(-0.7, -1.7), R: hk(0.4, 1.4) }] },
  '4': {
    name: 'Sweep',
    keys: [
      { t: 0, L: hk(-0.8, 0.2), R: hk(1.8, 0.2) },
      { t: 0.35, L: hk(-0.8, 0.2), R: hk(-0.7, 0.3) },
      { t: 60, L: hk(-0.8, 0.2), R: hk(-0.7, 0.3) },
    ],
  },
  '5': { name: 'Hold still', keys: [{ t: 0, L: hk(-0.7, 0.4), R: hk(0.7, 0.4) }, { t: 1, L: hk(-0.7, 0.4), R: hk(0.7, 0.4) }] },
  '0': { name: 'Nobody', keys: [{ t: 0, L: hk(0, 0), R: hk(0, 0), nobody: true }, { t: 1, L: hk(0, 0), R: hk(0, 0), nobody: true }] },
};

function DemoPhone({ roomId }: { roomId: string }) {
  const drag = useRef<{ x: number; y: number } | null>(null);
  const clip = useRef<{ keys: Key[]; t0: number; loop: boolean }>({ keys: SCRIPT, t0: performance.now(), loop: true });
  const offset = useRef({ x: 0, h: 0 });
  const mode = useRef<BodyMode>('upper');
  const [caption, setCaption] = useState('');
  const n = useRef(0);

  useEffect(() => {
    const id = setInterval(() => {
      const c = clip.current;
      const s = (performance.now() - c.t0) / 1000;
      const end = c.keys.at(-1)!.t;
      const key = keyAt(c.loop ? s : Math.min(s, end - 1e-3), c.keys);
      const { x, h } = offset.current;
      const moved = { ...key, L: { x: key.L.x + x, h: key.L.h + h }, R: { x: key.R.x + x, h: key.R.h + h } };
      body.set(pointsFor(moved, mode.current, n.current++));
      setCaption((old) => (c.loop ? (key.say ?? '') : old));
    }, 33);
    return () => clearInterval(id);
  }, []);

  const byHand = (k: string) => {
    const p = BY_HAND[k];
    if (!p) return;
    clip.current = { keys: p.keys, t0: performance.now(), loop: false };
    setCaption(`By hand: ${p.name}`);
  };
  const script = () => {
    clip.current = { keys: SCRIPT, t0: performance.now(), loop: true };
    offset.current = { x: 0, h: 0 };
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (BY_HAND[e.key]) byHand(e.key);
      else if (e.key === 'a' || e.key === 'A') script();
      else if (e.key === 'h' || e.key === 'H') body.thermal(HEAT[(heat = (heat + 1) % HEAT.length)]!);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    offset.current = { x: offset.current.x + (e.clientX - d.x) / 60, h: offset.current.h - (e.clientY - d.y) / 60 };
    drag.current = { x: e.clientX, y: e.clientY };
  };
  return (
    <aside className="demo-phone" aria-label="Pretend phone">
      <div className="phone-frame">
        <Phone roomId={roomId} onSnapshot={(s: PhoneSnapshot) => (mode.current = s.opts.mode)} />
      </div>
      <p className="caption" aria-live="polite">
        {caption}
      </p>
      <div className="pad" onPointerDown={down} onPointerMove={move} onPointerUp={() => (drag.current = null)} role="presentation">
        Drag here to move the pretend conductor’s hands
      </div>
      <div className="row wrap">
        <button type="button" onClick={script}>
          Script (A)
        </button>
        {Object.entries(BY_HAND).map(([k, p]) => (
          <button key={k} type="button" onClick={() => byHand(k)}>
            {k} {p.name}
          </button>
        ))}
      </div>
      <div className="row wrap">
        <button type="button" onClick={() => body.thermal(HEAT[(heat = (heat + 1) % HEAT.length)]!)}>
          Heat (H)
        </button>
        <button type="button" onClick={() => body.stopByUser()}>
          Stop in the app
        </button>
        <button type="button" onClick={() => body.deny(true)}>
          Camera off
        </button>
        <button type="button" onClick={() => body.deny(false)}>
          Camera on
        </button>
      </div>
      <p className="muted small">A pretend iPhone: synthetic movement, no camera.</p>
    </aside>
  );
}

/** `#/autoplay`: start a room (standing) and pair the pretend phone, for screenshots. No sound (no click). */
function Autoplay() {
  const api = useApi();
  const { status } = useStacks();
  useEffect(() => {
    if (status !== 'signedIn') return;
    let cancelled = false;
    api
      .post<{ room: { id: string } }>('/rooms', { name: 'Demo' })
      .then(({ room }) => {
        if (!cancelled) window.location.hash = `#/room/${room.id}/standing`;
      })
      .catch(() => {
        if (!cancelled) window.location.hash = '#/';
      });
    return () => {
      cancelled = true;
    };
  }, [api, status]);
  return null;
}

function DemoPage() {
  const { segments } = useHashRoute();
  const room = segments[0] === 'room' && segments[1];
  return (
    <div className={`demo-split${room ? ' with-phone' : ''}`}>
      {segments[0] === 'autoplay' && <Autoplay />}
      <div className="demo-screen">
        <App />
      </div>
      {room && <DemoPhone key={segments[1]} roomId={segments[1]!} />}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DemoApp demo={createDemo(demoOptions())}>
      <DemoPage />
    </DemoApp>
  </StrictMode>,
);
