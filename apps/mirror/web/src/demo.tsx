import { StrictMode, useEffect, useRef, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { createDemo, DemoApp } from '@stacks/demo';
import { FAKE_POSES, fakeBody, fakeGameKit, installFakeNative, type ThermalState } from '@stacks/native';
import { useApi, useHashRoute, useStacks } from '@stacks/web';
import { App, demoOptions } from './demo/setup';
import { Phone } from './Phone';
import './styles.css';

/**
 * The demo is one page: the desktop on the left and a pretend iPhone on the right, as the same
 * persona (two seats: `screen` and `phone`), with the room running in the page. The phone's body
 * tracker is `fakeBody`: synthetic poses only (no recording of a real person). Number keys pick a
 * pose, drag moves the body, Heat steps the thermal state, and Deny / Stop try those cases. It sways
 * and cycles poses on its own when left alone, so screenshots move.
 */
const body = fakeBody({ wobble: true });
installFakeNative({ ...body.handlers, ...fakeGameKit() });
const HEAT: ThermalState[] = ['nominal', 'fair', 'serious', 'critical'];
let heat = 0;

function DemoPhone({ roomId }: { roomId: string }) {
  const drag = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      const i = Number(e.key) - 1;
      if (Number.isInteger(i) && FAKE_POSES[i]) body.pose(FAKE_POSES[i]!);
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
    body.move((d.x - e.clientX) / 300, (e.clientY - d.y) / 300); // mirrored: drag right moves the drawing right
    drag.current = { x: e.clientX, y: e.clientY };
  };
  return (
    <aside className="demo-phone" aria-label="Pretend phone">
      <div className="phone-frame">
        <Phone roomId={roomId} />
      </div>
      <div className="pad" onPointerDown={down} onPointerMove={move} onPointerUp={() => (drag.current = null)} role="presentation">
        Drag here to move the pretend player
      </div>
      <div className="row wrap">
        {FAKE_POSES.map((p, i) => (
          <button key={p} type="button" onClick={() => body.pose(p)}>
            {i + 1} {p}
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
      <p className="muted small">A pretend iPhone: synthetic poses, no camera.</p>
    </aside>
  );
}

/** `#/autoplay`: start a room and pair the pretend phone, for screenshots. */
function Autoplay() {
  const api = useApi();
  const { status } = useStacks();
  useEffect(() => {
    if (status !== 'signedIn') return;
    let cancelled = false;
    void api.post<{ room: { id: string } }>('/rooms', { name: 'Demo' }).then(({ room }) => {
      if (!cancelled) window.location.hash = `#/room/${room.id}`;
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
