/**
 * The demo's clips (`docs/specs/198-conductor.md`, "Demo mode"): synthetic movement as keyframes of
 * the hands in body units, eased and turned into `FakePoints` for `fakeBody().set`. Code, not
 * recordings: no recording of a real person goes in git. Pure, so a test plays the whole script
 * through the real signals and gestures.
 */
import type { BodyMode, FakePoints } from '@stacks/native';

export interface HandKey {
  /** Mirrored x (negative: the screen's left, the player's own left hand) and height, body units from the shoulders. */
  x: number;
  h: number;
}

export interface Key {
  /** Seconds from the clip's start. */
  t: number;
  L: HandKey;
  R: HandKey;
  /** Nobody in view. */
  nobody?: boolean;
  /** The right wrist drops one frame in three. */
  flaky?: boolean;
  /** The hips' sideways offset, body units (standing sway). */
  sway?: number;
  /** A label for the demo's caption. */
  say?: string;
}

const DOWN: [HandKey, HandKey] = [
  { x: -0.7, h: -1.7 },
  { x: 0.7, h: -1.7 },
];
const UP: [HandKey, HandKey] = [
  { x: -0.4, h: 1.4 },
  { x: 0.4, h: 1.4 },
];
const MID: [HandKey, HandKey] = [
  { x: -0.9, h: 0 },
  { x: 0.9, h: 0 },
];
const k = (t: number, [L, R]: [HandKey, HandKey], more: Partial<Key> = {}): Key => ({ t, L, R, ...more });
const hk = (x: number, h: number): HandKey => ({ x, h });

/** The whole demo, about 44 s, then it loops. Each part shows one thing. */
export const SCRIPT: Key[] = [
  k(0, DOWN, { say: 'Arms down: ready' }),
  k(1.5, DOWN),
  k(2.3, UP, { say: 'Both hands up: begin' }),
  k(4.0, UP),
  k(4.8, MID, { say: 'Rise and fall' }),
  k(5.8, [hk(-1.2, 0.8), hk(1.0, -0.6)]),
  k(6.8, [hk(-0.8, -0.6), hk(1.3, 1.0)]),
  k(7.8, [hk(-1.4, 0.6), hk(0.7, 0.2)]),
  k(8.6, UP, { say: 'Both up: crescendo' }),
  k(10.0, UP),
  k(10.8, [hk(-0.8, 0.2), hk(1.8, 0.2)], { say: 'A sweep: the next chord' }),
  k(11.4, [hk(-0.8, 0.2), hk(1.8, 0.2)]),
  k(11.75, [hk(-0.8, 0.2), hk(-0.7, 0.3)]),
  k(13.2, [hk(-1.8, 0.1), hk(0.8, 0.3)]),
  k(13.8, [hk(-1.8, 0.1), hk(0.8, 0.3)]),
  k(14.15, [hk(0.6, 0.2), hk(0.8, 0.3)], { say: 'And back' }),
  k(15.0, [hk(-0.7, 0.4), hk(0.7, 0.4)], { say: 'Hold still: sustain' }),
  k(18.0, [hk(-0.7, 0.4), hk(0.7, 0.4)]),
  k(18.6, [hk(-2.2, 0.6), hk(2.2, 0.6)], { say: 'Wide and fast: harmony', sway: 0.4 }),
  k(19.2, [hk(-1.6, 1.4), hk(1.6, -0.4)], { sway: -0.4 }),
  k(19.8, [hk(-2.3, -0.2), hk(2.3, 1.2)], { sway: 0.4 }),
  k(20.4, [hk(-1.6, 1.2), hk(1.6, 0.0)], { sway: -0.4 }),
  k(21.0, [hk(-2.2, 0.4), hk(2.2, 0.6)], { sway: 0 }),
  k(21.6, MID, { flaky: true, say: 'A wrist missing one frame in three' }),
  k(22.6, [hk(-1.0, 0.8), hk(1.1, -0.4)], { flaky: true }),
  k(23.6, [hk(-0.8, -0.2), hk(0.9, 0.9)], { flaky: true }),
  k(24.4, DOWN, { say: 'Arms down: rest' }),
  k(26.2, DOWN),
  k(27.0, [DOWN[0], hk(0.4, 1.4)], { say: 'Right hand alone: the next piece' }),
  k(29.0, [DOWN[0], hk(0.4, 1.4)]),
  k(29.6, DOWN),
  k(30.4, UP, { say: 'Both up: play again' }),
  k(31.8, UP),
  k(32.6, [hk(-1.2, 0.4), hk(1.2, 0.6)]),
  k(33.4, [hk(-0.9, -0.3), hk(1.0, 1.0)]),
  k(34.0, MID, { nobody: true, say: 'Out of view: the music waits' }),
  k(38.5, MID, { nobody: true }),
  k(38.6, MID, { say: 'Back in view' }),
  k(40.0, MID),
  k(40.8, UP, { say: 'Both up: begin' }),
  k(42.4, UP),
  k(43.4, DOWN),
  k(44.0, DOWN),
];
export const SCRIPT_S = SCRIPT.at(-1)!.t;

const ease = (u: number) => u * u * (3 - 2 * u);
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;

/** The keyframe pose at `s` seconds (looping), eased between keys. */
export function keyAt(s: number, script: Key[] = SCRIPT): Key {
  const end = script.at(-1)!.t;
  const t = ((s % end) + end) % end;
  let i = 0;
  while (i < script.length - 2 && script[i + 1]!.t <= t) i++;
  const a = script[i]!;
  const b = script[i + 1]!;
  const u = ease(Math.max(0, Math.min(1, (t - a.t) / Math.max(1e-6, b.t - a.t))));
  return {
    t,
    L: { x: lerp(a.L.x, b.L.x, u), h: lerp(a.L.h, b.L.h, u) },
    R: { x: lerp(a.R.x, b.R.x, u), h: lerp(a.R.h, b.R.h, u) },
    nobody: a.nobody,
    flaky: a.flaky,
    sway: lerp(a.sway ?? 0, b.sway ?? 0, u),
    say: a.say ?? script.slice(0, i + 1).reverse().find((x) => x.say)?.say,
  };
}

/** The body around the hands, in picture fractions (unmirrored, y down), for each mode. */
const BASE: Record<BodyMode, { ls: [number, number]; rs: [number, number]; rest: FakePoints }> = {
  full: {
    ls: [0.6, 0.26],
    rs: [0.4, 0.26],
    rest: {
      nose: [0.5, 0.17],
      leftEye: [0.515, 0.157],
      rightEye: [0.485, 0.157],
      leftEar: [0.535, 0.167],
      rightEar: [0.465, 0.167],
      neck: [0.5, 0.24],
      root: [0.5, 0.52],
      leftHip: [0.56, 0.53],
      rightHip: [0.44, 0.53],
      leftKnee: [0.57, 0.7],
      rightKnee: [0.43, 0.7],
      leftAnkle: [0.58, 0.87],
      rightAnkle: [0.42, 0.87],
    },
  },
  // Seated far enough back that raised and wide arms stay in the picture (the spec's framing).
  upper: {
    ls: [0.6, 0.5],
    rs: [0.4, 0.5],
    rest: {
      nose: [0.5, 0.41],
      leftEye: [0.512, 0.4],
      rightEye: [0.488, 0.4],
      leftEar: [0.53, 0.408],
      rightEar: [0.47, 0.408],
      neck: [0.5, 0.48],
    },
  },
};

const W = 720;
const H = 1280;

/**
 * `FakePoints` for a key: shoulders fixed, each wrist where the key puts it (body units → pixels,
 * mirrored back to the camera's view), each elbow between. `n` is the frame number (for the flaky
 * wrist). A wrist past the picture's edge is left out, as Vision would.
 */
export function pointsFor(key: Key, mode: BodyMode, n = 0): FakePoints {
  if (key.nobody) return {};
  const b = BASE[mode];
  const sway = mode === 'full' ? (key.sway ?? 0) : 0;
  const ls: [number, number] = [b.ls[0], b.ls[1]];
  const rs: [number, number] = [b.rs[0], b.rs[1]];
  const u = Math.hypot((ls[0] - rs[0]) * W, (ls[1] - rs[1]) * H);
  const ox = ((ls[0] + rs[0]) / 2) * W;
  const oy = ((ls[1] + rs[1]) / 2) * H;
  // Mirrored x back to the picture: the player's left hand (screen left, x < 0) is on the picture's right.
  const wrist = (hk: HandKey): [number, number] => [(ox - hk.x * u) / W, (oy - hk.h * u) / H];
  const elbow = (s: [number, number], w: [number, number]): [number, number] => [s[0] + (w[0] - s[0]) * 0.5 + (w[0] > s[0] ? 0.02 : -0.02), s[1] + (w[1] - s[1]) * 0.5 + 0.03];
  const lw = wrist(key.L);
  const rw = wrist(key.R);
  const inside = (p: [number, number]) => p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1;
  const pts: FakePoints = { ...b.rest, leftShoulder: ls, rightShoulder: rs, leftElbow: elbow(ls, lw), rightElbow: elbow(rs, rw) };
  if (inside(lw)) pts.leftWrist = lw;
  if (inside(rw) && !(key.flaky && n % 3 === 0)) pts.rightWrist = rw;
  if (sway && pts.root) {
    const sx = (sway * u) / W;
    for (const j of ['root', 'leftHip', 'rightHip'] as const) pts[j] = [pts[j]![0] + sx, pts[j]![1]];
  }
  return pts;
}
