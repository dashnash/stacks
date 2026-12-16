import { describe, expect, it } from 'vitest';
import { encodeFrames, FrameReader, readControl, type BleChannel } from '@stacks/native';
import { HELLO_WAIT_MS, LocalLinkHost, type AdmitResult, type PlayerConnection, type PlayerLink } from '../src/index';

/** A LocalLinkHost with a hand-run clock and admit, and the phone's end done by hand. */
function rig(answers: (AdmitResult | ((link: PlayerLink) => Promise<AdmitResult>))[]) {
  let now = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const hellos: unknown[] = [];
  const host = new LocalLinkHost({
    admit: (hello, link) => {
      hellos.push(hello);
      const a = answers.shift() ?? { refused: 'error' };
      return typeof a === 'function' ? a(link) : a;
    },
    now: () => now,
    later: (ms, fn) => void timers.push({ at: now + ms, fn }),
  });
  const got: [BleChannel, unknown][] = [];
  const reader = new FrameReader({ onMessage: (ch, t) => got.push([ch, ch === 'control' ? readControl(t) : JSON.parse(t)]), onBroken: () => got.push(['control', 'BROKEN']) });
  let closed = false;
  host.attach(182, () => void (closed = true));
  let seq = 0;
  const say = (msg: unknown) => {
    for (const f of encodeFrames('control', seq++, JSON.stringify(msg), 182)) host.onFrame(f);
    for (let f = host.nextFrame(); f; f = host.nextFrame()) reader.push(f);
  };
  const pass = (ms: number) => {
    now += ms;
    timers.sort((a, b) => a.at - b.at);
    while (timers.length && timers[0]!.at <= now) timers.shift()!.fn();
    for (let f = host.nextFrame(); f; f = host.nextFrame()) reader.push(f);
  };
  const drain = () => {
    for (let f = host.nextFrame(); f; f = host.nextFrame()) reader.push(f);
  };
  return { host, hellos, got, say, pass, drain, closed: () => closed };
}

const seated = (): AdmitResult => ({
  connection: { input: () => {}, message: () => {}, dropped: () => {} } as unknown as PlayerConnection,
  player: { id: 'u_ann~gun', userId: 'u_ann', device: 'gun', name: 'Ann' },
  resume: 'sgr1.new',
});

describe('LocalLinkHost refusals', () => {
  it('busy (rate limits) is not final: the hello is tried again a moment later, on the same link', () => {
    const t = rig([{ refused: 'busy' }, seated()]);
    t.say({ hello: { resume: 'sgr1.old' } });
    expect(t.host.status).not.toBe('refused');
    expect(t.got).toEqual([]);
    t.pass(2000);
    expect(t.hellos).toEqual([{ resume: 'sgr1.old' }, { resume: 'sgr1.old' }]);
    expect(t.host.status).toBe('live');
    expect(t.got).toEqual([['control', { resume: 'sgr1.new' }]]);
    expect(t.closed()).toBe(false);
  });

  it('a resume whose seat is gone: told `ticket`, then a ticket hello on the same link seats it', () => {
    const t = rig([{ refused: 'ticket' }, seated()]);
    t.say({ hello: { resume: 'sgr1.stale' } });
    expect(t.got).toEqual([['control', { refused: 'ticket' }]]);
    expect(t.host.status).toBe('connecting');
    t.pass(1000);
    expect(t.closed()).toBe(false);
    t.say({ hello: { ticket: 'sgt1.fresh' } });
    expect(t.host.status).toBe('live');
  });

  it('a ticket that is no good is final: told why, then the link is closed', () => {
    const t = rig([{ refused: 'ticket' }]);
    t.say({ hello: { ticket: 'sgt1.expired' } });
    expect(t.host).toMatchObject({ status: 'refused', refusal: 'ticket' });
    t.pass(1000);
    expect(t.closed()).toBe(true);
  });
});

describe('LocalLinkHost: a pause between admit tries', () => {
  it('a pause during a busy retry\'s wait is applied once seated: paused, the seat\'s grace running', () => {
    const dropped: string[] = [];
    const seat = (): AdmitResult => ({ ...seated(), connection: { input: () => {}, message: () => {}, dropped: () => dropped.push('dropped') } as unknown as PlayerConnection });
    const t = rig([{ refused: 'busy' }, seat()]);
    t.say({ hello: { ticket: 'sgt1.ok' } });
    t.say({ pause: true });
    t.pass(2000);
    expect(t.host.status).toBe('paused');
    expect(dropped).toEqual(['dropped']);
  });
});

describe('LocalLinkHost: goodbye', () => {
  it('a long "game over" goes out whole before "bye" (control would otherwise overtake it), then the link closes', async () => {
    let link!: PlayerLink;
    const t = rig([
      async (l) => {
        link = l;
        return seated();
      },
    ]);
    t.say({ hello: { ticket: 'sgt1.ok' } });
    await Promise.resolve();
    await Promise.resolve();
    t.drain();
    t.got.length = 0;
    link.event(JSON.stringify({ over: { reason: 'time_limit', results: 'r'.repeat(2000) } }));
    t.host.close();
    // A frame or two at a time, as a real link takes them.
    for (let i = 0; i < 40 && !t.closed(); i++) t.pass(20);
    expect(t.got.map(([ch, m]) => (ch === 'event' ? 'over' : JSON.stringify(m)))).toEqual(['over', '{"bye":true}']);
    expect(t.closed()).toBe(true);
  });
});

describe('LocalLinkHost: the seat taken over', () => {
  async function seatedRig() {
    let link!: PlayerLink;
    const t = rig([
      async (l) => {
        link = l;
        return seated();
      },
    ]);
    t.say({ hello: { ticket: 'sgt1.ok' } });
    await Promise.resolve();
    await Promise.resolve();
    t.drain();
    t.got.length = 0;
    return { t, link: () => link };
  }

  it('closed by the game with no "game over" (another connection took the seat): the phone hears "replaced", then bye', async () => {
    const { t, link } = await seatedRig();
    link().close();
    for (let i = 0; i < 40 && !t.closed(); i++) t.pass(20);
    expect(t.got).toEqual([['event', { over: { reason: 'replaced' } }], ['control', { bye: true }]]);
  });

  it('a "game over" too large for the link still goes, without its results; no "replaced" after it', async () => {
    const { t, link } = await seatedRig();
    link().event(JSON.stringify({ over: { reason: 'time_limit', results: 'r'.repeat(20_000) } }));
    link().close();
    for (let i = 0; i < 40 && !t.closed(); i++) t.pass(20);
    expect(t.got).toEqual([['event', { over: { reason: 'time_limit' } }], ['control', { bye: true }]]);
  });

  it('closed after its own "game over" (left): just the one', async () => {
    const { t, link } = await seatedRig();
    link().event(JSON.stringify({ over: { reason: 'left' } }));
    link().close();
    for (let i = 0; i < 40 && !t.closed(); i++) t.pass(20);
    expect(t.got).toEqual([['event', { over: { reason: 'left' } }], ['control', { bye: true }]]);
  });
});

describe('LocalLinkHost: what a Bluetooth link does not carry', () => {
  it('an event over 16 KB is not sent to a Bluetooth phone, and the link stays up', async () => {
    let link!: PlayerLink;
    const t = rig([
      async (l) => {
        link = l;
        return seated();
      },
    ]);
    t.say({ hello: { ticket: 'sgt1.ok' } });
    await Promise.resolve();
    await Promise.resolve();
    t.drain();
    t.got.length = 0;
    link.event(JSON.stringify({ map: 'm'.repeat(60_000) }));
    link.event(JSON.stringify({ small: 1 }));
    t.pass(20);
    expect(t.got).toEqual([['event', { small: 1 }]]);
    expect(t.host.status).toBe('live');
    expect(t.closed()).toBe(false);
  });

  it('refused by the transport (`link`: too small): a hello that comes after can\'t seat it', () => {
    const t = rig([seated()]);
    t.host.refuse('link');
    t.say({ hello: { ticket: 'sgt1.ok' } });
    expect(t.hellos).toEqual([]);
    expect(t.host).toMatchObject({ status: 'refused', refusal: 'link' });
  });
});

describe('LocalLinkHost: a phone that is busy with another computer', () => {
  it('says `busy`: refused, hung up, and not to be reconnected', () => {
    const t = rig([]);
    t.say({ refused: 'busy' });
    expect(t.host).toMatchObject({ status: 'refused', refusal: 'busy' });
    expect(t.closed()).toBe(true);
  });
});

describe('LocalLinkHost: a phone that never says hello', () => {
  it('keepalives alone (a phone with no ticket to send) do not hold the link: hung up after the wait', () => {
    const t = rig([]);
    for (let s = 0; s < HELLO_WAIT_MS / 1000 - 1; s++) {
      t.say({ k: 1 });
      t.pass(1000);
      t.host.tick();
    }
    expect(t.closed()).toBe(false);
    for (let s = 0; s < 3; s++) {
      t.say({ k: 1 });
      t.pass(1000);
      t.host.tick();
    }
    expect(t.closed()).toBe(true);
    // Final, so the screen doesn't reconnect it every 10 s: it is added again once it can say hello.
    expect(t.host).toMatchObject({ status: 'refused', refusal: 'hello' });
  });

  it('a phone holding a seat that says nothing (its page asleep in the background) is hung up, but not refused: its grace runs on', async () => {
    const t = rig([async () => seated()]);
    t.say({ hello: { ticket: 'sgt1.ok' } });
    await Promise.resolve();
    await Promise.resolve();
    expect(t.host.status).toBe('live');
    // The screen reconnects; the page can't say hello yet.
    t.host.detach('disconnected');
    t.host.attach(182, () => {});
    for (let s = 0; s < HELLO_WAIT_MS / 1000 + 2; s++) {
      t.pass(1000);
      t.host.heardNow();
      t.host.tick();
    }
    expect(t.host.status).not.toBe('refused');
    expect(t.host.refusal).toBeNull();
  });

  it('a phone that pauses before its hello (the user switched apps) is not refused: the wait restarts when it is back', () => {
    const t = rig([]);
    t.say({ pause: true });
    for (let s = 0; s < HELLO_WAIT_MS / 1000 + 5; s++) {
      t.say({ k: 1 });
      t.pass(1000);
      t.host.tick();
    }
    expect(t.closed()).toBe(false);
    t.say({ pause: false });
    for (let s = 0; s < HELLO_WAIT_MS / 1000 + 2; s++) {
      t.say({ k: 1 });
      t.pass(1000);
      t.host.tick();
    }
    expect(t.host).toMatchObject({ status: 'refused', refusal: 'hello' });
  });

  it('paused while a resume is admitted, then the resume refused: no `hello` refusal while it is away', async () => {
    let answer!: (r: AdmitResult) => void;
    const t = rig([() => new Promise<AdmitResult>((r) => (answer = r))]);
    t.say({ hello: { resume: 'sgr1.stale' } });
    t.say({ pause: true });
    answer({ refused: 'ticket' });
    await Promise.resolve();
    await Promise.resolve();
    for (let s = 0; s < HELLO_WAIT_MS / 1000 + 5; s++) {
      t.say({ k: 1 });
      t.pass(1000);
      t.host.tick();
    }
    expect(t.host.status).not.toBe('refused');
    expect(t.closed()).toBe(false);
  });

  it('after a resume refused as `ticket`, the phone has the same while again for its ticket hello', () => {
    const t = rig([{ refused: 'ticket' }]);
    t.pass(HELLO_WAIT_MS - 1000);
    t.say({ hello: { resume: 'sgr1.stale' } });
    for (let s = 0; s < HELLO_WAIT_MS / 1000 - 1; s++) {
      t.say({ k: 1 });
      t.pass(1000);
      t.host.tick();
    }
    expect(t.closed()).toBe(false);
  });
});

describe('LocalLinkHost while a hello is being admitted', () => {
  /** An admit that seats at once (the room says welcome) but answers later, as RoomServer's does. */
  function slowAdmit() {
    let answer!: () => void;
    const dropped: string[] = [];
    const fn = (link: PlayerLink) =>
      new Promise<AdmitResult>((resolve) => {
        link.event(JSON.stringify({ welcome: { rejoined: false } }));
        answer = () => resolve({ ...seated(), connection: { input: () => {}, message: () => {}, dropped: () => void dropped.push('dropped') } as unknown as PlayerConnection });
      });
    return { fn, answer: () => answer(), dropped };
  }

  it('the resume token reaches the phone before welcome', async () => {
    const slow = slowAdmit();
    const t = rig([slow.fn]);
    t.say({ hello: { ticket: 'sgt1.ok' } });
    expect(t.got).toEqual([]);
    slow.answer();
    await Promise.resolve();
    await Promise.resolve();
    t.drain();
    expect(t.got).toEqual([
      ['control', { resume: 'sgr1.new' }],
      ['event', { welcome: { rejoined: false } }],
    ]);
  });

  it('keepalives still go out while a slow admit runs (the phone would drop a silent screen after 3 s)', () => {
    const slow = slowAdmit();
    const t = rig([slow.fn]);
    t.say({ hello: { ticket: 'sgt1.ok' } });
    for (let i = 0; i < 4; i++) {
      t.pass(1000);
      t.host.tick();
      t.drain();
    }
    expect(t.got.length).toBeGreaterThanOrEqual(3);
    expect(t.got.every(([ch, m]) => ch === 'control' && (m as { k?: number }).k === 1)).toBe(true);
  });

  it('closed while a hello is being admitted (the room is over): not seated, the seat let go', async () => {
    const slow = slowAdmit();
    const t = rig([slow.fn]);
    t.say({ hello: { ticket: 'sgt1.ok' } });
    t.host.close();
    slow.answer();
    await Promise.resolve();
    await Promise.resolve();
    expect(t.host.status).toBe('closed');
    expect(slow.dropped).toEqual(['dropped']);
  });

  it('a pause that arrives meanwhile is applied once seated: paused, and the grace runs', async () => {
    const slow = slowAdmit();
    const t = rig([slow.fn]);
    t.say({ hello: { ticket: 'sgt1.ok' } });
    t.say({ pause: true });
    slow.answer();
    await Promise.resolve();
    await Promise.resolve();
    expect(t.host.status).toBe('paused');
    expect(slow.dropped).toEqual(['dropped']);
  });
});
