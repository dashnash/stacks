import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createDemo, DemoApp } from '@stacks/demo';
import { FAKE_POSES, fakeBody, fakeGameKit, fakeMotion, installFakeNative, type ThermalState } from '@stacks/native';
import { App, demoOptions } from './demo/setup';
import './styles.css';

const demo = createDemo(demoOptions());

// The demo pretends to be the iOS app: a CoreMotion that sways on its own (so the Lab moves), a
// Game kit that says yes, and a body tracker with synthetic poses (no recording of a real person).
// `?native=off` shows the plain-browser page instead.
if (new URLSearchParams(location.search).get('native') !== 'off') {
  const motion = fakeMotion({ wobble: true });
  const body = fakeBody({ wobble: true });
  installFakeNative({ ...motion.handlers, ...fakeGameKit(), ...body.handlers });
  // The Body tab's pretend phone: 1-6 pick a pose, arrows or a drag move it, H heats it up.
  const heat: ThermalState[] = ['nominal', 'fair', 'serious', 'critical'];
  let hot = 0;
  window.addEventListener('keydown', (e) => {
    if (location.hash !== '#/body') return;
    const pose = FAKE_POSES[Number(e.key) - 1];
    if (pose) body.pose(pose);
    const step = 0.02;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (move) {
      e.preventDefault();
      body.move(move[0]!, move[1]!);
    }
    if (e.key === 'h' || e.key === 'H') body.thermal(heat[(hot = (hot + 1) % heat.length)]!);
  });
  let drag: { x: number; y: number; w: number; h: number } | null = null;
  window.addEventListener('pointerdown', (e) => {
    const el = (e.target as Element | null)?.closest?.('[data-body-canvas]');
    if (el) drag = { x: e.clientX, y: e.clientY, w: el.clientWidth, h: el.clientHeight };
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    // The picture is mirrored on screen: dragging right moves the body to the left of the camera's picture.
    body.move(-(e.clientX - drag.x) / drag.w, (e.clientY - drag.y) / drag.h);
    drag = { ...drag, x: e.clientX, y: e.clientY };
  });
  window.addEventListener('pointerup', () => (drag = null));
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DemoApp demo={demo}>
      <App />
    </DemoApp>
  </StrictMode>,
);
