/**
 * Body tracking for @stacks/native (`body.start`, #179): the frame and stats shapes the app streams,
 * helpers to read them, the degrade table, and `fakeBody`, the synthetic stand-in demos and tests
 * drive. The app sends coordinates only: the page never gets a picture.
 */

import { NativeError } from './index';

/** Vision's 19 body joints (`VNHumanBodyPoseObservation.JointName`), in its order. */
export const BODY_JOINTS = [
  'nose',
  'leftEye',
  'rightEye',
  'leftEar',
  'rightEar',
  'neck',
  'leftShoulder',
  'rightShoulder',
  'leftElbow',
  'rightElbow',
  'leftWrist',
  'rightWrist',
  'root',
  'leftHip',
  'rightHip',
  'leftKnee',
  'rightKnee',
  'leftAnkle',
  'rightAnkle',
] as const;
export type BodyJoint = (typeof BODY_JOINTS)[number];

/** `full`: standing, feet in view. `upper`: seated, no waist (Vision never sees the hips seated). */
export type BodyMode = 'full' | 'upper';

/** 0-1 in the upright portrait picture, unmirrored, origin top left, y down; `c` is Vision's confidence. */
export interface BodyPoint {
  x: number;
  y: number;
  c: number;
}

/** One tracked camera frame. Missing joints are absent, never guessed. */
export interface BodyFrame {
  /** Seconds from the stream's start to the capture. */
  t: number;
  /** Capture to the moment the app handed the frame to the page, in ms. */
  ms: number;
  /** The picture in pixels: x and y are fractions of different lengths (use them for angles). */
  size: { w: number; h: number };
  /** Bodies seen; the joints are the biggest one's. 0: nobody (no joints, no outline). */
  people: number;
  joints: Partial<Record<BodyJoint, BodyPoint>>;
  /** Around the biggest person blob, clockwise on screen (only when asked for and not degraded away). */
  outline?: [number, number][];
}

export type ThermalState = 'nominal' | 'fair' | 'serious' | 'critical';

/** About once a second. Rates are per second over the last second; `drops` count from the start. */
export interface BodyStats {
  /** `paused`: the app is in the background; `interrupted`: iOS took the camera away. */
  state: 'running' | 'paused' | 'interrupted';
  /** The rate the app aims for now (lower when degraded). */
  hz: number;
  /** 0-3, see DEGRADE. */
  level: number;
  thermal: ThermalState;
  /** Is the outline being sent now? */
  outline: boolean;
  captured: number;
  processed: number;
  tracked: number;
  drops: {
    late: number;
    outOfBuffers: number;
    discontinuity: number;
    other: number;
    failed: number;
  };
  /** Capture to the page, and Vision alone: ms over the last 5 s (nearest rank). */
  latency: { p50: number | null; p95: number | null };
  vision: { p50: number | null; p95: number | null };
}

/** What arrives on the channel once per display frame. `end`: the stream stopped (Stop, or a failure). */
export interface BodyBatch {
  frames?: BodyFrame[];
  stats?: BodyStats;
  end?: { code: 'cancelled' | 'failed'; message: string };
}

export interface BodyStartArgs {
  mode?: BodyMode;
  outline?: boolean;
  /** 16-128 (default 64). */
  outlinePoints?: number;
  /** 10-30 (default 30): a ceiling; the app goes lower when the phone gets hot. */
  hz?: number;
  /** 0.1-0.9 (default 0.3): joints below it are left out. */
  minConfidence?: number;
  /** Only the front camera for now (`back` is `unsupported`). */
  camera?: 'front' | 'back';
  /** `full` (default): the app's camera view covers the screen; `inset`: a small view, the page stays visible. */
  preview?: 'full' | 'inset';
  /** Replaces the framing line (at most 120 characters). */
  prompt?: string;
}

export interface BodyStartResult {
  channel: string;
  hz: number;
  size: { w: number; h: number };
  camera: 'front';
}

export const BODY_LIMITS = {
  minHz: 10,
  maxHz: 30,
  minPoints: 16,
  maxPoints: 128,
  minConfidence: 0.1,
  maxConfidence: 0.9,
  maxPrompt: 120,
  maxFrameBytes: 4096,
  maxFramesPerBatch: 4,
  /** A level falls one step only after the phone has been cooler for this long. */
  recoverSeconds: 30,
} as const;

const clamp = (v: number | undefined, lo: number, hi: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/** `body.start` args with every default and clamp applied (what the app does too). */
export function bodyArgs(a: BodyStartArgs = {}): Required<Omit<BodyStartArgs, 'prompt'>> & { prompt?: string } {
  const out: Required<Omit<BodyStartArgs, 'prompt'>> & { prompt?: string } = {
    mode: a.mode === 'upper' ? 'upper' : 'full',
    outline: a.outline === true,
    outlinePoints: Math.round(clamp(a.outlinePoints, BODY_LIMITS.minPoints, BODY_LIMITS.maxPoints, 64)),
    hz: Math.round(clamp(a.hz, BODY_LIMITS.minHz, BODY_LIMITS.maxHz, BODY_LIMITS.maxHz)),
    minConfidence: clamp(a.minConfidence, BODY_LIMITS.minConfidence, BODY_LIMITS.maxConfidence, 0.3),
    camera: a.camera === 'back' ? 'back' : 'front',
    preview: a.preview === 'inset' ? 'inset' : 'full',
  };
  if (a.prompt) out.prompt = a.prompt.slice(0, BODY_LIMITS.maxPrompt);
  return out;
}

/** The lines a skeleton is drawn with. */
export const BODY_BONES: readonly (readonly [BodyJoint, BodyJoint])[] = [
  ['leftEar', 'leftEye'],
  ['leftEye', 'nose'],
  ['nose', 'rightEye'],
  ['rightEye', 'rightEar'],
  ['nose', 'neck'],
  ['neck', 'leftShoulder'],
  ['neck', 'rightShoulder'],
  ['leftShoulder', 'leftElbow'],
  ['leftElbow', 'leftWrist'],
  ['rightShoulder', 'rightElbow'],
  ['rightElbow', 'rightWrist'],
  ['neck', 'root'],
  ['root', 'leftHip'],
  ['root', 'rightHip'],
  ['leftHip', 'leftKnee'],
  ['leftKnee', 'leftAnkle'],
  ['rightHip', 'rightKnee'],
  ['rightKnee', 'rightAnkle'],
];

const ARMS: BodyJoint[] = ['leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist'];
const LEGS: BodyJoint[] = ['leftHip', 'rightHip', 'leftKnee', 'rightKnee', 'leftAnkle', 'rightAnkle'];

/** The joints a pose needs in each mode (the head is in neither; seated has no waist). */
export function requiredJoints(mode: BodyMode): BodyJoint[] {
  return mode === 'upper' ? [...ARMS] : [...ARMS, ...LEGS];
}

/** Tracked: three quarters of the mode's required joints are present (9 of 12 standing, 5 of 6 seated), as the app's stats count. */
export function isTracked(frame: Pick<BodyFrame, 'joints'>, mode: BodyMode): boolean {
  const need = requiredJoints(mode);
  return need.filter((j) => frame.joints[j]).length >= Math.ceil(need.length * 0.75);
}

const swapSide = (name: string) => (name.startsWith('left') ? `right${name.slice(4)}` : name.startsWith('right') ? `left${name.slice(5)}` : name);

/**
 * The frame as a mirror shows it, for drawing to the player: x becomes 1 - x and left and right
 * names swap (the outline stays clockwise). The names are then the mirrored figure's own, as if it
 * were a person facing you: the player's left hand, drawn on the screen's left, is `rightWrist`.
 * Draw with it; measure on the frame as sent, where `left*` is always the player's left.
 */
export function mirrored(frame: BodyFrame): BodyFrame {
  const joints: BodyFrame['joints'] = {};
  for (const [name, p] of Object.entries(frame.joints)) {
    if (p) joints[swapSide(name) as BodyJoint] = { ...p, x: 1 - p.x };
  }
  const out: BodyFrame = { ...frame, joints };
  if (frame.outline) out.outline = frame.outline.map(([x, y]) => [1 - x, y] as [number, number]).reverse();
  return out;
}

/** What the app gives up as the phone heats (ProcessInfo.thermalState); the same table as native/protocol/v1.json. */
export const DEGRADE: readonly {
  thermal: ThermalState;
  level: number;
  maxHz: number;
  outlineEvery: number;
}[] = [
  { thermal: 'nominal', level: 0, maxHz: 30, outlineEvery: 1 },
  { thermal: 'fair', level: 1, maxHz: 30, outlineEvery: 2 },
  { thermal: 'serious', level: 2, maxHz: 30, outlineEvery: 0 },
  { thermal: 'critical', level: 3, maxHz: 15, outlineEvery: 0 },
];

/** The degrade level: it rises at once, and falls one step after the phone has been cooler for `recoverSeconds`. */
export class BodyDegrade {
  level = 0;
  private lowerSince: number | null = null;

  /** Feed the thermal state at `now` (seconds); returns the level. */
  update(thermal: ThermalState, now: number): number {
    const target = DEGRADE.find((d) => d.thermal === thermal)?.level ?? 0;
    if (target >= this.level) {
      this.level = target;
      this.lowerSince = null;
    } else if (this.lowerSince === null) {
      this.lowerSince = now;
    } else if (now - this.lowerSince >= BODY_LIMITS.recoverSeconds) {
      this.level -= 1;
      this.lowerSince = target < this.level ? now : null;
    }
    return this.level;
  }

  /** The rate and outline this level allows, for a stream that asked for `hz`. */
  applied(hz: number): { hz: number; outlineEvery: number } {
    const d = DEGRADE[this.level]!;
    return { hz: Math.min(hz, d.maxHz), outlineEvery: d.outlineEvery };
  }
}

/** `count` points evenly spaced along a closed path. */
export function resample(path: [number, number][], count: number): [number, number][] {
  if (path.length < 2 || count <= 0) return path.slice();
  const lengths = path.map((a, i) => {
    const b = path[(i + 1) % path.length]!;
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  });
  const total = lengths.reduce((s, l) => s + l, 0);
  if (!total) return [path[0]!];
  const out: [number, number][] = [];
  let i = 0;
  let walked = 0;
  for (let k = 0; k < count; k++) {
    const target = (total * k) / count;
    while (i < path.length - 1 && walked + lengths[i]! < target) walked += lengths[i++]!;
    const a = path[i]!;
    const b = path[(i + 1) % path.length]!;
    const f = lengths[i]! > 0 ? (target - walked) / lengths[i]! : 0;
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

// ---------------------------------------------------------------------------------------------
// fakeBody: synthetic poses only. No recording of a real person goes in git.

export const FAKE_POSES = ['tPose', 'armsUp', 'wave', 'seated', 'seatedWristDrop', 'nobody'] as const;
export type FakePose = (typeof FAKE_POSES)[number];

type Pts = Partial<Record<BodyJoint, [number, number]>>;
/** A synthetic pose for `fakeBody().set`: x, y per joint (0-1, unmirrored, y down); a joint left out is absent. */
export type FakePoints = Pts;

// Standing, as the front camera sees a player about 2 m away (unmirrored: their left is on the right).
const HEAD: Pts = {
  nose: [0.5, 0.17],
  leftEye: [0.515, 0.157],
  rightEye: [0.485, 0.157],
  leftEar: [0.535, 0.167],
  rightEar: [0.465, 0.167],
  neck: [0.5, 0.24],
};
const TRUNK: Pts = {
  leftShoulder: [0.6, 0.26],
  rightShoulder: [0.4, 0.26],
  root: [0.5, 0.52],
  leftHip: [0.56, 0.53],
  rightHip: [0.44, 0.53],
  leftKnee: [0.57, 0.7],
  rightKnee: [0.43, 0.7],
  leftAnkle: [0.58, 0.87],
  rightAnkle: [0.42, 0.87],
};
const DOWN: Pts = {
  leftElbow: [0.62, 0.38],
  leftWrist: [0.63, 0.5],
  rightElbow: [0.38, 0.38],
  rightWrist: [0.37, 0.5],
};
// Seated, closer: head to lap fills the picture and Vision never sees the waist.
const SEATED: Pts = {
  nose: [0.5, 0.27],
  leftEye: [0.525, 0.25],
  rightEye: [0.475, 0.25],
  leftEar: [0.56, 0.265],
  rightEar: [0.44, 0.265],
  neck: [0.5, 0.41],
  leftShoulder: [0.68, 0.45],
  rightShoulder: [0.32, 0.45],
  leftElbow: [0.77, 0.66],
  rightElbow: [0.23, 0.66],
  leftWrist: [0.66, 0.8],
  rightWrist: [0.34, 0.8],
};

/** The pose's joints at `s` seconds and frame number `n` (the wave moves; the wrist drop skips frames). */
export function fakePosePoints(pose: FakePose, s: number, n: number): Pts {
  switch (pose) {
    case 'nobody':
      return {};
    case 'tPose':
      return {
        ...HEAD,
        ...TRUNK,
        leftElbow: [0.74, 0.26],
        leftWrist: [0.88, 0.26],
        rightElbow: [0.26, 0.26],
        rightWrist: [0.12, 0.26],
      };
    case 'armsUp':
      return {
        ...HEAD,
        ...TRUNK,
        leftElbow: [0.65, 0.15],
        leftWrist: [0.67, 0.05],
        rightElbow: [0.35, 0.15],
        rightWrist: [0.33, 0.05],
      };
    case 'wave': {
      // The right forearm swings ±35° about upright, about once a second (lengths in pixels, 720x1280).
      const a = ((35 * Math.PI) / 180) * Math.sin(s * 2 * Math.PI * 0.9);
      const elbow: [number, number] = [0.27, 0.22];
      return {
        ...HEAD,
        ...TRUNK,
        leftElbow: DOWN.leftElbow,
        leftWrist: DOWN.leftWrist,
        rightElbow: elbow,
        rightWrist: [elbow[0] + (Math.sin(a) * 130) / 720, elbow[1] - (Math.cos(a) * 130) / 1280],
      };
    }
    case 'seated':
      return { ...SEATED };
    case 'seatedWristDrop': {
      const p = { ...SEATED };
      if (n % 3 === 0) delete p.rightWrist; // one frame in three, as Phase 0 measured at under 5 ft
      return p;
    }
  }
}

/** The joints' convex hull, padded and resampled: a stand-in for the person outline. */
export function fakeOutline(points: [number, number][], count: number, pad = 0.035): [number, number][] {
  if (points.length < 3) return [];
  // Andrew's monotone chain, in pixel-like units so the padding is round.
  const px = points.map(([x, y]) => [x * 720, y * 1280] as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0]! - o[0]!) * (b[1]! - o[1]!) - (a[1]! - o[1]!) * (b[0]! - o[0]!);
  const half = (list: [number, number][]) => {
    const h: [number, number][] = [];
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2]!, h[h.length - 1]!, p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  const hull = [...half(px), ...half([...px].reverse())];
  const cx = hull.reduce((s, p) => s + p[0], 0) / hull.length;
  const cy = hull.reduce((s, p) => s + p[1], 0) / hull.length;
  const grow = pad * 720;
  const padded = hull.map(([x, y]) => {
    const d = Math.hypot(x - cx, y - cy) || 1;
    return [(x + ((x - cx) / d) * grow) / 720, (y + ((y - cy) / d) * grow) / 1280] as [number, number];
  });
  // y down, so this hull runs clockwise on screen.
  return resample(padded, count).map(([x, y]) => [round(Math.min(1, Math.max(0, x)), 3), round(Math.min(1, Math.max(0, y)), 3)] as [number, number]);
}

export interface FakeBodyOptions {
  /** When untouched for 3 s, sway and cycle through the standing poses (for demos and screenshots). */
  wobble?: boolean;
  /** Clock and timers, for tests. */
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
}

interface Ctx {
  emit: (channel: string, payload: unknown) => void;
}

/**
 * A pretend body tracker for `installFakeNative`: `{ ...fake.handlers }` answers `body.*`. It
 * streams synthetic poses at the asked rate, batched at ~60/s like the app, and stats once a
 * second (made up from its own clock: `processed` is the rate, latency a constant). `pose(name)`
 * picks one (number keys in a demo), `move(dx, dy)` shifts it (drag), `thermal(state)` walks the
 * degrade table, `deny()` turns camera access off, `stopByUser()` acts like the app's Stop.
 */
export function fakeBody(opts: FakeBodyOptions = {}) {
  const now = opts.now ?? (() => Date.now());
  const every = opts.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clear = opts.clearInterval ?? ((id: unknown) => clearInterval(id as ReturnType<typeof setInterval>));
  let pose: FakePose = 'tPose';
  let custom: Pts | null = null;
  let offset: [number, number] = [0, 0];
  let touchedAt = -Infinity;
  let thermal: ThermalState = 'nominal';
  let denied = false;
  let timer: unknown = null;
  let channel: string | null = null;
  let emit: Ctx['emit'] | null = null;
  let count = 0;
  let args: ReturnType<typeof bodyArgs> | null = null;
  let degrade = new BodyDegrade();
  const AUTO: FakePose[] = ['tPose', 'armsUp', 'wave', 'tPose'];

  const current = (tMs: number): { pose: FakePose; sway: [number, number] } => {
    if (custom || !opts.wobble || tMs - touchedAt < 3000) return { pose, sway: [0, 0] };
    const s = tMs / 1000;
    return {
      pose: AUTO[Math.floor(s / 3) % AUTO.length]!,
      sway: [0.03 * Math.sin(s * 0.7), 0.01 * Math.sin(s * 1.1)],
    };
  };

  const frameAt = (tMs: number, t0: number, n: number): BodyFrame => {
    const a = args!;
    const { pose: p, sway } = current(tMs);
    const pts = custom ?? fakePosePoints(p, tMs / 1000, n);
    const joints: BodyFrame['joints'] = {};
    const xy: [number, number][] = [];
    for (const name of BODY_JOINTS) {
      const q = pts[name];
      if (!q) continue;
      const x = round(Math.min(1, Math.max(0, q[0] + offset[0] + sway[0])), 3);
      const y = round(Math.min(1, Math.max(0, q[1] + offset[1] + sway[1])), 3);
      const c = name.endsWith('Wrist') ? 0.62 : 0.9;
      if (c < a.minConfidence) continue;
      joints[name] = { x, y, c };
      xy.push([x, y]);
    }
    const people = xy.length ? 1 : 0;
    const frame: BodyFrame = {
      t: round((tMs - t0) / 1000, 3),
      ms: 58,
      size: { w: 720, h: 1280 },
      people,
      joints,
    };
    const outlineEvery = degrade.applied(a.hz).outlineEvery;
    if (a.outline && people && outlineEvery && n % outlineEvery === 0) frame.outline = fakeOutline(xy, a.outlinePoints);
    return frame;
  };

  const stop = () => {
    if (timer !== null) clear(timer);
    timer = null;
    channel = null;
    emit = null;
  };

  const handlers = {
    'body.requestPermission': () => ({
      permission: denied ? ('denied' as const) : ('granted' as const),
    }),
    'body.start': (raw: BodyStartArgs, ctx: Ctx): BodyStartResult => {
      const a = bodyArgs(raw);
      if (a.camera === 'back') throw new NativeError('unsupported', 'Body tracking uses the front camera');
      stop(); // as the app: a new start ends the old stream, even if it then fails
      if (denied) throw new NativeError('forbidden', 'Camera access is off for DashyHQ: turn it on in Settings');
      args = a;
      degrade = new BodyDegrade(); // each stream has its own clock, as each app stream has its own BodyStream
      const id = `fake-body-${++count}`;
      channel = id;
      emit = ctx.emit;
      const t0 = now();
      let sent = 0;
      let next = 0; // the time of the next frame, in seconds from t0
      let nextStats = t0 + 1000; // once a second, on a timetable (no drift)
      let tracked: number[] = [];
      timer = every(() => {
        const t = now();
        if (channel !== id) return;
        const level = degrade.update(thermal, (t - t0) / 1000);
        const hz = degrade.applied(a.hz).hz;
        const frames: BodyFrame[] = [];
        // After a long stall (a background tab), skip to the frames a batch would keep.
        next = Math.max(next, (t - t0) / 1000 - BODY_LIMITS.maxFramesPerBatch / hz);
        while (next <= (t - t0) / 1000) {
          const f = frameAt(t0 + next * 1000, t0, sent++);
          frames.push(f);
          if (isTracked(f, a.mode)) tracked.push(next);
          next += 1 / hz;
        }
        const batch: BodyBatch = {};
        if (frames.length) batch.frames = frames.slice(-BODY_LIMITS.maxFramesPerBatch);
        if (t >= nextStats - 1) {
          const since = (nextStats - t0) / 1000 - 1;
          tracked = tracked.filter((s) => s > since + 1e-9); // the last second, not both of its ends
          nextStats += 1000;
          const outlineOn = a.outline && degrade.applied(a.hz).outlineEvery > 0;
          batch.stats = {
            state: 'running',
            hz,
            level,
            thermal,
            outline: outlineOn,
            captured: hz,
            processed: hz,
            tracked: tracked.length,
            drops: {
              late: 0,
              outOfBuffers: 0,
              discontinuity: 0,
              other: 0,
              failed: 0,
            },
            latency: { p50: 58, p95: 62 },
            vision: { p50: 17, p95: 19 },
          };
        }
        if (batch.frames || batch.stats) ctx.emit(id, batch);
      }, 1000 / 60);
      return {
        channel: id,
        hz: a.hz,
        size: { w: 720, h: 1280 },
        camera: 'front',
      };
    },
    'body.stop': (a: { channel: string }) => {
      if (a.channel === channel) stop();
      return {};
    },
  };

  const touch = () => {
    touchedAt = now();
  };
  return {
    handlers,
    /** Pick a pose (it holds; with `wobble`, for 3 s before cycling again). */
    pose(name: FakePose) {
      pose = name;
      custom = null;
      touch();
    },
    /**
     * Strike any synthetic pose: `points` gives x, y per joint (0-1, unmirrored, y down); a joint left
     * out is absent. It holds (no wobble) until `pose(name)` or `set(null)`. Never a recording of a
     * real person.
     */
    set(points: FakePoints | null) {
      custom = points ? (Object.fromEntries(Object.entries(points).map(([k, p]) => [k, [p[0], p[1]]])) as Pts) : null;
      touch();
    },
    /** Shift the body, in picture fractions (a drag). */
    move(dx: number, dy: number) {
      offset = [Math.max(-0.4, Math.min(0.4, offset[0] + dx)), Math.max(-0.4, Math.min(0.4, offset[1] + dy))];
      touch();
    },
    /** The phone's pretend thermal state: the stream degrades by DEGRADE. */
    thermal(state: ThermalState) {
      thermal = state;
    },
    /** Camera access off (or back on): `requestPermission` says `denied`, `start` is `forbidden`. */
    deny(on = true) {
      denied = on;
    },
    /** As if the person pressed Stop in the app's camera view. */
    stopByUser() {
      if (channel && emit)
        emit(channel, {
          end: { code: 'cancelled', message: 'Stopped' },
        } satisfies BodyBatch);
      stop();
    },
    get running() {
      return channel !== null;
    },
    /** The last `body.start`'s args, as the app would read them. */
    get args() {
      return args;
    },
    /** The pose being shown: `custom` while `set` holds one. */
    get currentPose(): FakePose | 'custom' {
      return custom ? 'custom' : current(now()).pose;
    },
    get level() {
      return degrade.level;
    },
    stop,
  };
}
