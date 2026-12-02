import { StrictMode, useEffect, useRef, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { createDemo, DemoApp } from '@stacks/demo';
import { fakeBody, fakeGameKit, installFakeNative, type BodyMode, type ThermalState } from '@stacks/native';
import { useApi, useHashRoute, useStacks } from '@stacks/web';
import { App, demoOptions } from './demo/setup';
import { Phone } from './Phone';
import { Autopilot, DEMO_SCRIPT } from './autopilot';
import { figure, modePoses, POSES, T_POSE, targetsFor } from '../../game/poses';
import type { PhoneSnapshot } from '../../game/protocol';
import './styles.css';

/**
 * The demo is one page: the desktop on the left and a pretend iPhone on the right, as the same
 * persona (two seats: `screen` and `phone`), with the room running in the page. The phone's body
 * tracker is `fakeBody`: synthetic poses only (no recording of a real person). The autopilot plays:
 * it holds a T, strikes each shape before it arrives, and slips on purpose now and then (a Good, a
 * miss, a flaky wrist, a pause and a late one). By hand: number keys strike library poses, T a T,
 * N nobody, A turns the autopilot back on, drag moves the body, H steps the heat.
 */
const body = fakeBody({ wobble: false });
installFakeNative({ ...body.handlers, ...fakeGameKit() });
const HEAT: ThermalState[] = ['nominal', 'fair', 'serious', 'critical'];
let heat = 0;

/** Press a desktop button by its name, as a person would (the demo's results picture). */
function press(name: string) {
  for (const b of document.querySelectorAll<HTMLButtonElement>('.demo-screen button')) if (b.textContent?.trim() === name) return b.click();
}

function DemoPhone({ roomId, autoplay, endEarly }: { roomId: string; autoplay: boolean; endEarly: boolean }) {
  const drag = useRef<{ x: number; y: number } | null>(null);
  const pilot = useRef<{ mode: BodyMode; p: Autopilot } | null>(null);
  const auto = useRef(true);
  const g = useRef<PhoneSnapshot | null>(null);
  const offset = useRef({ x: 0, y: 0 });

  const strike = (pts: ReturnType<typeof figure> | null) => {
    if (!pts) return body.set(null);
    const { x, y } = offset.current;
    const moved: typeof pts = {};
    for (const [k, [px, py]] of Object.entries(pts)) moved[k as keyof typeof pts] = [px + x, py + y];
    body.set(moved);
  };
  const byHand = (pts: ReturnType<typeof figure>) => {
    auto.current = false;
    strike(pts);
  };
  const mode = (): BodyMode => g.current?.opts.mode ?? 'upper';

  useEffect(() => {
    const id = setInterval(() => {
      const snap = g.current;
      if (!auto.current || !snap) return;
      if (!pilot.current || pilot.current.mode !== snap.opts.mode) pilot.current = { mode: snap.opts.mode, p: new Autopilot(snap.opts.mode, DEMO_SCRIPT, !autoplay) };
      strike(pilot.current.p.points(snap.g, performance.now()));
      if (endEarly && snap.g.st === 'play' && snap.g.sc > 0) press('End game');
    }, 33);
    return () => clearInterval(id);
  }, [autoplay, endEarly]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      const k = e.key.toLowerCase();
      const poses = modePoses(mode());
      const i = Number(e.key) - 1;
      if (Number.isInteger(i) && i >= 0 && poses[i] !== undefined) byHand(figure(targetsFor(POSES[poses[i]!]!, mode())!, mode()));
      else if (k === 't') byHand(figure(targetsFor(POSES[T_POSE]!, mode())!, mode()));
      else if (k === 'n') byHand({});
      else if (k === 'a') auto.current = true;
      else if (k === 'h') body.thermal(HEAT[(heat = (heat + 1) % HEAT.length)]!);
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
    // Mirrored: drag right moves the drawing right.
    offset.current = { x: offset.current.x + (d.x - e.clientX) / 300, y: offset.current.y + (e.clientY - d.y) / 300 };
    drag.current = { x: e.clientX, y: e.clientY };
  };
  return (
    <aside className="demo-phone" aria-label="Pretend phone">
      <div className="phone-frame">
        <Phone roomId={roomId} onSnapshot={(s) => (g.current = s)} />
      </div>
      <div className="pad" onPointerDown={down} onPointerMove={move} onPointerUp={() => (drag.current = null)} role="presentation">
        Drag here to move the pretend player
      </div>
      <div className="row wrap">
        <button type="button" onClick={() => (auto.current = true)}>
          Autopilot (A)
        </button>
        <button type="button" onClick={() => byHand(figure(targetsFor(POSES[T_POSE]!, mode())!, mode()))}>
          T
        </button>
        <button type="button" onClick={() => byHand({})}>
          Nobody (N)
        </button>
        {modePoses('full').map((p, i) => (
          <button key={p} type="button" onClick={() => targetsFor(POSES[p]!, mode()) && byHand(figure(targetsFor(POSES[p]!, mode())!, mode()))}>
            {i + 1} {POSES[p]!.name}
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

/** `#/autoplay`: start a room in standing mode and pair the pretend phone, for screenshots. */
function Autoplay({ end }: { end: boolean }) {
  const api = useApi();
  const { status } = useStacks();
  useEffect(() => {
    if (status !== 'signedIn') return;
    let cancelled = false;
    api
      .post<{ room: { id: string } }>('/rooms', { name: 'Demo' })
      .then(({ room }) => {
        if (!cancelled) window.location.hash = `#/room/${room.id}/standing${end ? '/end' : ''}`;
      })
      // No room (both demo rooms in use, say): back to the list, which shows the open rooms.
      .catch(() => {
        if (!cancelled) window.location.hash = '#/';
      });
    return () => {
      cancelled = true;
    };
  }, [api, status, end]);
  return null;
}

function DemoPage() {
  const { segments } = useHashRoute();
  const room = segments[0] === 'room' && segments[1];
  return (
    <div className={`demo-split${room ? ' with-phone' : ''}`}>
      {segments[0] === 'autoplay' && <Autoplay end={segments[1] === 'results'} />}
      <div className="demo-screen">
        <App />
      </div>
      {room && <DemoPhone key={segments[1]} roomId={segments[1]!} autoplay={segments[2] === 'standing'} endEarly={segments[3] === 'end'} />}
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
