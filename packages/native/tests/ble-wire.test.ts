import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BLE_DOWN_CHARACTERISTIC,
  BLE_INFO_CHARACTERISTIC,
  BLE_NAME,
  BLE_UP_CHARACTERISTIC,
  bleName,
  encodeFrames,
  FrameReader,
  KEEPALIVE_MS,
  MAX_FRAME_BYTES,
  MAX_QUEUED_BYTES,
  MIN_FRAME_BYTES,
  Outbox,
  readHeader,
  readInfo,
  SILENCE_MS,
  STACKS_GAME_SERVICE,
  type BleChannel,
} from '../src/index';

const wire = JSON.parse(readFileSync(join(__dirname, '../../../native/protocol/ble-v1.json'), 'utf8'));
const hex = (f: Uint8Array) => Buffer.from(f).toString('hex');
const unhex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));

function reader(maxMessageBytes?: number) {
  const got: [BleChannel, string][] = [];
  const broken: string[] = [];
  const r = new FrameReader({ onMessage: (ch, text) => got.push([ch, text]), onBroken: (why) => broken.push(why), ...(maxMessageBytes ? { maxMessageBytes } : {}) });
  return { r, got, broken };
}

describe('the wire file (native/protocol/ble-v1.json, shared with the Swift side)', () => {
  it('names the same service, characteristics, name and timings as this package', () => {
    expect(wire.gatt).toEqual({ service: STACKS_GAME_SERVICE, info: BLE_INFO_CHARACTERISTIC, up: BLE_UP_CHARACTERISTIC, down: BLE_DOWN_CHARACTERISTIC });
    expect(new RegExp(wire.name.pattern).source).toBe(BLE_NAME.source);
    expect(BLE_NAME.test(wire.name.example)).toBe(true);
    expect(wire.timing).toEqual({ keepaliveMs: KEEPALIVE_MS, silenceMs: SILENCE_MS, maxQueuedBytes: MAX_QUEUED_BYTES, minFrameBytes: MIN_FRAME_BYTES, maxFrameBytes: MAX_FRAME_BYTES });
    expect(readInfo(new TextEncoder().encode(JSON.stringify(wire.info.example)))).toEqual(wire.info.example);
  });

  it.each(wire.encode as { name: string; ch: BleChannel; seq: number; text: string; frameBytes: number; frames: string[] }[])('encodes: $name', (c) => {
    expect(encodeFrames(c.ch, c.seq, c.text, c.frameBytes).map(hex)).toEqual(c.frames);
    const { r, got } = reader();
    // A reader that has seen the sequence numbers before this one.
    if (c.ch !== 'state' && c.seq > 0) return;
    for (const f of c.frames) r.push(unhex(f));
    expect(got).toEqual([[c.ch, c.text]]);
  });

  it.each(wire.read as { name: string; frames: string[]; messages: [BleChannel, string][]; broken?: boolean }[])('reads: $name', (c) => {
    const { r, got, broken } = reader();
    for (const f of c.frames) r.push(unhex(f));
    expect(got).toEqual(c.messages);
    expect(broken.length > 0).toBe(!!c.broken);
  });
});

describe('frames', () => {
  it('carry the channel, first/last and the sequence number in a 3-byte header', () => {
    const [a, b] = encodeFrames('event', 0x1234, 'x'.repeat(70), 64);
    expect(readHeader(a!)).toEqual({ ch: 'event', first: true, last: false, seq: 0x1234 });
    expect(readHeader(b!)).toEqual({ ch: 'event', first: false, last: true, seq: 0x1234 });
    expect(a!.length).toBe(64);
    expect(readHeader(new Uint8Array([0x01]))).toBeNull();
    expect(readHeader(new Uint8Array(MAX_FRAME_BYTES + 1))).toBeNull();
    expect(() => encodeFrames('state', 0, 'x', 3)).toThrow(RangeError);
  });

  it('round-trip a Whee-sized input at MTUs from the smallest to the largest', () => {
    const input = JSON.stringify({ i: { seq: 1, t: 1, samples: Array.from({ length: 8 }, (_, k) => ({ t: k, q: [0.1, 0.2, 0.3, 0.9], r: [1, 2, 3], a: [0.01, 0.02, 0.03] })) } });
    for (const fb of [MIN_FRAME_BYTES, 185, 247, MAX_FRAME_BYTES]) {
      const frames = encodeFrames('state', 9, input, fb);
      expect(frames.every((f) => f.length <= fb)).toBe(true);
      const { r, got } = reader();
      for (const f of frames) r.push(f);
      expect(got).toEqual([['state', input]]);
    }
  });

  it('a message longer than the reader takes is skipped, said so, and the link carries on in order', () => {
    const got: [BleChannel, string][] = [];
    const broken: string[] = [];
    const over: [BleChannel, number][] = [];
    const r = new FrameReader({ onMessage: (ch, t) => got.push([ch, t]), onBroken: (w) => broken.push(w), onOversize: (ch, n) => over.push([ch, n]), maxMessageBytes: 100 });
    for (const f of encodeFrames('state', 0, 's'.repeat(200), 64)) r.push(f);
    for (const f of encodeFrames('state', 1, '{"ok":1}', 64)) r.push(f);
    for (const f of encodeFrames('event', 0, 'e'.repeat(200), 64)) r.push(f);
    for (const f of encodeFrames('event', 1, '{"next":1}', 64)) r.push(f);
    expect(got).toEqual([
      ['state', '{"ok":1}'],
      ['event', '{"next":1}'],
    ]);
    expect(over.map(([ch]) => ch)).toEqual(['state', 'event']);
    expect(broken).toEqual([]);
  });

  it('takes a 16 000-character snapshot of three-byte characters (GameHost\'s cap, in UTF-8)', () => {
    const { r, got } = reader();
    const text = JSON.stringify({ s: '€'.repeat(15_990) });
    for (const f of encodeFrames('state', 0, text, MAX_FRAME_BYTES)) r.push(f);
    expect(got).toEqual([['state', text]]);
  });

  it('a broken reader stays broken', () => {
    const { r, got, broken } = reader();
    for (const f of encodeFrames('event', 5, '{}', 64)) r.push(f);
    for (const f of encodeFrames('event', 0, '{}', 64)) r.push(f);
    expect(got).toEqual([]);
    expect(broken).toHaveLength(1);
  });
});

describe('Outbox, the paced sender', () => {
  const drain = (o: Outbox, max = 1000) => {
    const frames: Uint8Array[] = [];
    for (let f = o.next(); f && frames.length < max; f = o.next()) frames.push(f);
    return frames;
  };

  it('sends control first, then events, then state, and frames read back in order', () => {
    const o = new Outbox(64);
    o.setState('{"s":1}');
    o.push('event', '{"e":1}');
    o.push('control', '{"k":1}');
    o.push('event', '{"e":2}');
    const { r, got } = reader();
    for (const f of drain(o)) r.push(f);
    expect(got).toEqual([
      ['control', '{"k":1}'],
      ['event', '{"e":1}'],
      ['event', '{"e":2}'],
      ['state', '{"s":1}'],
    ]);
    expect(o.pending).toBe(false);
  });

  it('newest wins: a state message that has not started is replaced and counted', () => {
    const o = new Outbox(64);
    o.setState('{"s":1}');
    o.setState('{"s":2}');
    o.setState('{"s":3}');
    const { r, got } = reader();
    for (const f of drain(o)) r.push(f);
    expect(got).toEqual([['state', '{"s":3}']]);
    expect(o.dropped).toBe(2);
  });

  it('finishes a state message once started, so a fast sender cannot starve the link', () => {
    const o = new Outbox(64);
    const big = (n: number) => JSON.stringify({ n, pad: 'x'.repeat(150) });
    o.setState(big(1));
    const { r, got } = reader();
    r.push(o.next()!); // the first frame of 1 is out
    o.setState(big(2));
    o.setState(big(3)); // replaces 2, which never started
    for (const f of drain(o)) r.push(f);
    expect(got.map(([, t]) => JSON.parse(t).n)).toEqual([1, 3]);
    expect(o.dropped).toBe(1);
  });

  it('an event arriving mid-way through a state message goes out between its frames, and both read back', () => {
    const o = new Outbox(64);
    o.setState(JSON.stringify({ pad: 'x'.repeat(150) }));
    const { r, got } = reader();
    r.push(o.next()!);
    o.push('event', '{"hit":1}');
    for (const f of drain(o)) r.push(f);
    expect(got.map(([ch]) => ch)).toEqual(['event', 'state']);
  });

  it('refuses more than 64 KB of queued events (the other side stopped taking frames)', () => {
    const o = new Outbox(MAX_FRAME_BYTES);
    const chunk = 'x'.repeat(4000);
    let ok = 0;
    while (o.push('event', chunk)) ok++;
    expect(ok).toBe(Math.floor(MAX_QUEUED_BYTES / (4000 + 3 * Math.ceil(4000 / (MAX_FRAME_BYTES - 3)))));
    drain(o, 10);
    expect(o.push('event', chunk)).toBe(true);
  });

  it('keeps frames within the size it was given, clamped to the link\'s limits, and counts what it sent', () => {
    const o = new Outbox(1000);
    expect(o.maxFrameBytes).toBe(MAX_FRAME_BYTES);
    o.setFrameBytes(10);
    expect(o.maxFrameBytes).toBe(MIN_FRAME_BYTES);
    o.push('event', 'y'.repeat(300));
    const frames = drain(o);
    expect(frames.every((f) => f.length <= MIN_FRAME_BYTES)).toBe(true);
    expect(o.sentFrames).toBe(frames.length);
    expect(o.sentBytes).toBe(frames.reduce((n, f) => n + f.length, 0));
  });

  it('reset starts the sequence numbers again (a new connection)', () => {
    const o = new Outbox(64);
    o.push('event', '{}');
    drain(o);
    o.reset();
    o.push('event', '{}');
    expect(readHeader(o.next()!)!.seq).toBe(0);
  });
});

describe('names and info', () => {
  it('advertises DQ and the room code', () => {
    expect(bleName('k7rm')).toBe('DQK7RM');
    expect(BLE_NAME.test(bleName('K7RM'))).toBe(true);
    expect(BLE_NAME.test('DQ-nope')).toBe(false);
  });
  it('reads info, and nothing else', () => {
    const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
    expect(readInfo(enc({ v: 1, mtu: 182, code: 'K7RM' }))).toEqual({ v: 1, app: '', mtu: 182, code: 'K7RM' });
    expect(readInfo(enc({ v: 1 }))).toBeNull();
    expect(readInfo(new TextEncoder().encode('not json'))).toBeNull();
  });
});
