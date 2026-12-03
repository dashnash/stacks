/**
 * Packing a `native.body` frame for a game room and back (`docs/specs/179-mirror.md`, "The wire";
 * ported from Mirror). Coordinates become integers 0-999: the protocol's 3 decimals, so nothing is
 * lost. Confidences are dropped (the frame has already left out joints under `minConfidence`).
 */
import { BODY_JOINTS, type BodyFrame } from '@stacks/native';

/** The phone asks for this many outline points: what keeps a screen snapshot under ~1 KB. */
export const OUTLINE_POINTS = 64;
/** Coordinates go as integers 0..QUANT (the protocol's 3 decimals, nothing lost). */
export const QUANT = 999;

/**
 * One frame from the phone (unreliable input, one per frame, ≤ 30/s). `j` holds x, y per joint in
 * `BODY_JOINTS` order (0-999; -1 for an absent joint); `o` the outline's x, y pairs.
 */
export interface PhoneInput {
  /** The phone page's frame sequence: from 1 when the page loads, then on across restarts (the room takes 0 as a new stream). */
  s: number;
  /** Capture time, in server milliseconds. */
  tc: number;
  /** People seen (0: nobody). */
  p: number;
  j: number[];
  o?: number[];
}

/** A frame as the server keeps it: the input plus when it arrived (server ms). */
export interface WireFrame extends PhoneInput {
  at: number;
}

const q = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * QUANT);
const unq = (n: number) => n / QUANT;

/** A frame as one input: `tc` is its capture time on the server's clock. */
export function pack(frame: BodyFrame, s: number, tc: number): PhoneInput {
  const j: number[] = [];
  for (const name of BODY_JOINTS) {
    const p = frame.joints[name];
    if (p) j.push(q(p.x), q(p.y));
    else j.push(-1, -1);
  }
  const input: PhoneInput = { s, tc: Math.round(tc * 10) / 10, p: frame.people, j };
  if (frame.outline?.length) {
    const o: number[] = [];
    for (const [x, y] of frame.outline.slice(0, OUTLINE_POINTS)) o.push(q(x), q(y));
    input.o = o;
  }
  return input;
}

/** Back to a `BodyFrame` (`c` is 1: the confidence isn't sent). `ms` and `t` are unknown here (0). */
export function unpack(input: Pick<PhoneInput, 'p' | 'j' | 'o'>): BodyFrame {
  const joints: BodyFrame['joints'] = {};
  BODY_JOINTS.forEach((name, i) => {
    const x = input.j[i * 2]!;
    const y = input.j[i * 2 + 1]!;
    if (x >= 0 && y >= 0) joints[name] = { x: unq(x), y: unq(y), c: 1 };
  });
  const frame: BodyFrame = { t: 0, ms: 0, size: { w: 720, h: 1280 }, people: input.p, joints };
  if (input.o?.length) {
    const outline: [number, number][] = [];
    for (let i = 0; i + 1 < input.o.length; i += 2) outline.push([unq(input.o[i]!), unq(input.o[i + 1]!)]);
    frame.outline = outline;
  }
  return frame;
}

const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Is this a well-formed input? Inputs come from a browser: anything else is dropped. */
export function validInput(v: unknown): v is PhoneInput {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const x = v as Record<string, unknown>;
  for (const k of Object.keys(x)) if (!['s', 'tc', 'p', 'j', 'o'].includes(k)) return false;
  if (!isInt(x.s, 0, Number.MAX_SAFE_INTEGER) || !fin(x.tc) || !isInt(x.p, 0, 100)) return false;
  if (!Array.isArray(x.j) || x.j.length !== BODY_JOINTS.length * 2) return false;
  for (let i = 0; i < x.j.length; i += 2) {
    const a = x.j[i];
    const b = x.j[i + 1];
    const absent = a === -1 && b === -1;
    if (!absent && !(isInt(a, 0, QUANT) && isInt(b, 0, QUANT))) return false;
  }
  if (x.o !== undefined) {
    if (!Array.isArray(x.o) || x.o.length % 2 !== 0 || x.o.length > OUTLINE_POINTS * 2) return false;
    if (!x.o.every((n) => isInt(n, 0, QUANT))) return false;
  }
  return true;
}
