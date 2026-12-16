/**
 * The Bluetooth game link's wire (#177, docs/specs/177-bluetooth-controllers.md): the GATT service
 * the DashyHQ app serves as a peripheral, and the frames both ends send on it. The Swift side
 * (`BleFraming.swift`) speaks the same format; both test against native/protocol/ble-v1.json.
 *
 * One frame per notification (`up`, phone → desktop) or write without response (`down`):
 *
 *   byte 0     flags: bits 0-1 channel (0 control, 1 state, 2 event), bit 2 FIRST, bit 3 LAST, bits 4-7 version 0
 *   bytes 1-2  message seq, u16 little-endian, per channel and direction
 *   bytes 3..  a slice of the message's UTF-8 JSON
 *
 * BLE retransmits at the link layer, so frames handed to the stack arrive in order or the
 * connection drops. Loss happens only in the sender's queue, which is ours: control and event
 * messages wait in order and are never dropped; state has one slot and the newest wins.
 */

export const STACKS_GAME_SERVICE = '00239a39-136a-4471-a570-af41429ff6f4';
/** Read: `{ v, app, mtu, code }` (JSON). */
export const BLE_INFO_CHARACTERISTIC = '8b463b1a-bdd2-41e2-8ba4-f1aeba57c5af';
/** Notify: phone → desktop frames. */
export const BLE_UP_CHARACTERISTIC = '8f87e564-6988-4d15-82ce-d1989a9230ad';
/** Write without response: desktop → phone frames. */
export const BLE_DOWN_CHARACTERISTIC = '31fb315d-f3ce-4fed-b02e-fa33e2b16386';

/** The wire version in every frame's flags (bits 4-7) and in `info.v`. */
export const BLE_WIRE_VERSION = 0;
export const BLE_INFO_VERSION = 1;
/** Bytes of header in every frame. */
export const FRAME_HEADER_BYTES = 3;
/** The smallest frame (header included) the link accepts; at the default ATT MTU (20) no game fits. */
export const MIN_FRAME_BYTES = 64;
/** ATT's limit on one attribute value (Bluetooth Core, ATT): no frame is ever longer. */
export const MAX_FRAME_BYTES = 512;
/** The advertised local name: `DQ` and the room code (8 bytes fit in iOS's scan response). */
export const BLE_NAME_PREFIX = 'DQ';
export const BLE_NAME = /^DQ[A-Z0-9]{4}$/;
/** Each side sends a keepalive after this long with nothing sent... */
export const KEEPALIVE_MS = 1000;
/** ...and takes this long of silence from the other side as a dropped link. */
export const SILENCE_MS = 3000;
/** The most bytes of control and event messages one side keeps queued before it gives up the link. */
export const MAX_QUEUED_BYTES = 64 * 1024;

export type BleChannel = 'control' | 'state' | 'event';
const CHANNELS: BleChannel[] = ['control', 'state', 'event'];
const CHANNEL_CODE: Record<BleChannel, number> = { control: 0, state: 1, event: 2 };
const FIRST = 0b0100;
const LAST = 0b1000;

/** The advertised name for a room code (`K7RM` → `DQK7RM`). */
export const bleName = (roomCode: string) => `${BLE_NAME_PREFIX}${roomCode.toUpperCase()}`;

/** What the phone's `info` characteristic says. */
export interface BleInfo {
  v: number;
  /** The app's version. */
  app: string;
  /** The largest frame the phone may notify (`CBCentral.maximumUpdateValueLength`), 0 before a central subscribes. */
  mtu: number;
  code: string;
}

/** Control messages (channel 0), both ways. */
export type BleControl =
  | { hello: { ticket: string } | { resume: string } }
  | { resume: string }
  | { refused: string }
  | { pause: boolean }
  | { k: 1 }
  | { bye: true };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Split one message into frames of at most `frameBytes` (header included). */
export function encodeFrames(ch: BleChannel, seq: number, text: string, frameBytes: number): Uint8Array[] {
  const room = Math.floor(frameBytes) - FRAME_HEADER_BYTES;
  if (!(room > 0)) throw new RangeError(`A frame of ${frameBytes} bytes has no room for data`);
  const body = encoder.encode(text);
  const frames: Uint8Array[] = [];
  for (let at = 0; at < body.length || frames.length === 0; at += room) {
    const slice = body.subarray(at, Math.min(body.length, at + room));
    const frame = new Uint8Array(FRAME_HEADER_BYTES + slice.length);
    const first = at === 0;
    const last = at + room >= body.length;
    frame[0] = CHANNEL_CODE[ch] | (first ? FIRST : 0) | (last ? LAST : 0) | (BLE_WIRE_VERSION << 4);
    frame[1] = seq & 0xff;
    frame[2] = (seq >> 8) & 0xff;
    frame.set(slice, FRAME_HEADER_BYTES);
    frames.push(frame);
  }
  return frames;
}

/** A frame's header, or null for something that isn't one. */
export function readHeader(frame: Uint8Array): { ch: BleChannel; first: boolean; last: boolean; seq: number } | null {
  if (frame.length < FRAME_HEADER_BYTES || frame.length > MAX_FRAME_BYTES) return null;
  const flags = frame[0]!;
  if (flags >> 4 !== BLE_WIRE_VERSION) return null;
  const ch = CHANNELS[flags & 0b11];
  if (!ch) return null;
  return { ch, first: (flags & FIRST) !== 0, last: (flags & LAST) !== 0, seq: frame[1]! | (frame[2]! << 8) };
}

export interface FrameReaderOptions {
  /** A whole message arrived. */
  onMessage(ch: BleChannel, text: string): void;
  /**
   * The link can't be trusted any more: a control or event message went missing or arrived out of
   * order, or a frame wasn't one. Close the link (the seat's grace starts).
   */
  onBroken(reason: string): void;
  /**
   * The longest message accepted, in UTF-8 bytes. Default `MAX_MESSAGE_BYTES` (a 16 000-character
   * snapshot, which `GameHost` allows, can take three bytes a character).
   */
  maxMessageBytes?: number;
  /** A message over `maxMessageBytes` was skipped (the link carries on, as WebRTC ignores one). */
  onOversize?(ch: BleChannel, bytes: number): void;
}

/** `FrameReader`'s default longest message: `GameHost`'s 16 000-character cap, in UTF-8 at worst. */
export const MAX_MESSAGE_BYTES = 48_000;

interface Building {
  seq: number;
  parts: Uint8Array[];
  bytes: number;
  /** Over the limit: the rest of its frames are read past, not kept. */
  skip?: boolean;
}

/**
 * Puts frames back together, one buffer per channel. A FIRST frame of a newer state message throws
 * away a half-built one (newest wins); control and event messages must come with consecutive
 * sequence numbers from 0, or the link is broken.
 */
export class FrameReader {
  private readonly partial: Record<BleChannel, Building | null> = { control: null, state: null, event: null };
  private readonly expect: Record<'control' | 'event', number> = { control: 0, event: 0 };
  private broken = false;
  constructor(private readonly opts: FrameReaderOptions) {}

  push(frame: Uint8Array): void {
    if (this.broken) return;
    const h = readHeader(frame);
    if (!h) return this.break('not a frame');
    const max = this.opts.maxMessageBytes ?? MAX_MESSAGE_BYTES;
    const data = frame.subarray(FRAME_HEADER_BYTES);
    let p = this.partial[h.ch];
    if (h.ch !== 'state') {
      const ordered = h.ch;
      if (h.first) {
        if (p) return this.break(`${ordered} message ${p.seq} cut short`);
        if (h.seq !== this.expect[ordered]) return this.break(`${ordered} message ${this.expect[ordered]} missing`);
        p = this.partial[h.ch] = { seq: h.seq, parts: [], bytes: 0 };
      } else if (!p || p.seq !== h.seq) return this.break(`${ordered} frame out of place`);
    } else if (h.first) p = this.partial.state = { seq: h.seq, parts: [], bytes: 0 };
    else if (!p || p.seq !== h.seq) return; // the rest of a state message we gave up on
    p.bytes += data.length;
    if (!p.skip) p.parts.push(data.slice());
    if (!p.skip && p.bytes > max) {
      // Too long: skip it. Ordered channels keep their place (its frames are read past to LAST).
      p.skip = true;
      p.parts = [];
      if (h.ch === 'state') this.partial.state = null;
      this.opts.onOversize?.(h.ch, p.bytes);
      if (h.ch === 'state') return;
    }
    if (!h.last) return;
    this.partial[h.ch] = null;
    if (h.ch !== 'state') this.expect[h.ch] = (h.seq + 1) & 0xffff;
    if (p.skip) return;
    const whole = new Uint8Array(p.bytes);
    let at = 0;
    for (const part of p.parts) {
      whole.set(part, at);
      at += part.length;
    }
    let text: string;
    try {
      text = decoder.decode(whole);
    } catch {
      if (h.ch === 'state') return;
      return this.break(`${h.ch} message is not text`);
    }
    this.opts.onMessage(h.ch, text);
  }

  private break(reason: string): void {
    this.broken = true;
    this.opts.onBroken(reason);
  }
}

interface Queued {
  frames: Uint8Array[];
  next: number;
  bytes: number;
}

/**
 * The paced sender. Messages go in whole; `next()` hands out one frame at a time, when the link
 * has room (the phone's transmit queue, the desktop's serialized writes, a test's throttle).
 * Control frames go first, then events, then state; frames of different channels may interleave,
 * one channel's never do. A state message that hasn't started is replaced by a newer one (counted
 * in `dropped`); once started, it is finished so a fast sender can't starve the link.
 */
export class Outbox {
  private readonly seq: Record<BleChannel, number> = { control: 0, state: 0, event: 0 };
  private readonly ordered: Record<'control' | 'event', Queued[]> = { control: [], event: [] };
  /** The state message being sent (once started it is finished). */
  private state: Queued | null = null;
  /** The newest state message not started yet. */
  private waitingState: string | null = null;
  private queuedBytes = 0;
  /** State messages replaced before they were sent. */
  dropped = 0;
  /** Frames and bytes handed out so far. */
  sentFrames = 0;
  sentBytes = 0;

  constructor(private frameBytes: number) {
    this.setFrameBytes(frameBytes);
  }

  /** The largest frame the link takes now (header included); applies to messages queued after this. */
  setFrameBytes(n: number): void {
    this.frameBytes = Math.max(MIN_FRAME_BYTES, Math.min(MAX_FRAME_BYTES, Math.floor(n)));
  }

  get maxFrameBytes(): number {
    return this.frameBytes;
  }

  /**
   * Queue a control or event message (never dropped). False when the queue is over
   * {@link MAX_QUEUED_BYTES}: the other side has stopped taking frames, so give up the link.
   */
  push(ch: 'control' | 'event', text: string): boolean {
    const frames = encodeFrames(ch, this.seq[ch], text, this.frameBytes);
    const bytes = frames.reduce((n, f) => n + f.length, 0);
    if (this.queuedBytes + bytes > MAX_QUEUED_BYTES) return false;
    this.seq[ch] = (this.seq[ch] + 1) & 0xffff;
    this.ordered[ch].push({ frames, next: 0, bytes });
    this.queuedBytes += bytes;
    return true;
  }

  /** Offer a state message: it replaces one that is waiting and hasn't started. */
  setState(text: string): void {
    if (this.waitingState !== null) this.dropped++;
    this.waitingState = text;
  }

  /** Are events (game over, say) still to go? */
  get eventsPending(): boolean {
    return this.ordered.event.length > 0;
  }

  /** Is there anything to send? */
  get pending(): boolean {
    return this.ordered.control.length > 0 || this.ordered.event.length > 0 || this.state !== null || this.waitingState !== null;
  }

  /** The next frame to send, or null when there is nothing. */
  /** The next frame to send; `controlOnly`: only control frames (keepalives) for now. */
  next(controlOnly = false): Uint8Array | null {
    for (const ch of controlOnly ? (['control'] as const) : (['control', 'event'] as const)) {
      const q = this.ordered[ch][0];
      if (!q) continue;
      const frame = q.frames[q.next++]!;
      if (q.next >= q.frames.length) {
        this.ordered[ch].shift();
        this.queuedBytes -= q.bytes;
      }
      return this.count(frame);
    }
    if (controlOnly) return null;
    if (!this.state && this.waitingState !== null) {
      this.state = { frames: encodeFrames('state', this.seq.state, this.waitingState, this.frameBytes), next: 0, bytes: 0 };
      this.seq.state = (this.seq.state + 1) & 0xffff;
      this.waitingState = null;
    }
    const s = this.state;
    if (!s) return null;
    const frame = s.frames[s.next++]!;
    if (s.next >= s.frames.length) this.state = null;
    return this.count(frame);
  }

  private count(frame: Uint8Array): Uint8Array {
    this.sentFrames++;
    this.sentBytes += frame.length;
    return frame;
  }

  /** Forget everything queued (a new connection starts its sequence numbers again from 0). */
  reset(): void {
    this.seq.control = this.seq.state = this.seq.event = 0;
    this.ordered.control = [];
    this.ordered.event = [];
    this.state = null;
    this.waitingState = null;
    this.queuedBytes = 0;
  }
}

/** Parse a control message, or null for anything else. */
export function readControl(text: string): BleControl | null {
  try {
    const m = JSON.parse(text) as unknown;
    return m && typeof m === 'object' && !Array.isArray(m) ? (m as BleControl) : null;
  } catch {
    return null;
  }
}

/** Parse the `info` characteristic. */
export function readInfo(bytes: Uint8Array): BleInfo | null {
  try {
    const m = JSON.parse(decoder.decode(bytes)) as Partial<BleInfo>;
    if (!m || typeof m.v !== 'number' || typeof m.mtu !== 'number' || typeof m.code !== 'string') return null;
    return { v: m.v, app: typeof m.app === 'string' ? m.app : '', mtu: m.mtu, code: m.code };
  } catch {
    return null;
  }
}

export const encodeText = (text: string) => encoder.encode(text);
export const decodeText = (bytes: Uint8Array) => decoder.decode(bytes);
