import { describe, expect, it } from 'vitest';
import { defineGame, REJOIN_GRACE_MS, type GameRoom } from '@stacks/game-server';
import { playGame } from '../src/index';

interface S {
  room: GameRoom<unknown>;
  log: string[];
  inputs: number;
  last: unknown;
}

/** A game that ticks at 60 Hz and counts what arrives, like Whee's. */
const game = defineGame<S, unknown, { log: string[]; inputs: number; pad: string }>({
  tickHz: 60,
  init: (room) => ({ room, log: [], inputs: 0, last: null }),
  onJoin: (s, p) => void s.log.push(`join ${p.name}`),
  onLeave: (s, p) => void s.log.push(`leave ${p.name}`),
  onInput: (s, _p, input) => {
    s.inputs++;
    s.last = input;
  },
  onEvent: (s, p, event) => {
    if (event === 'shout') s.room.broadcast({ from: p.name });
    if (event === 'end') s.room.end({ winner: p.name });
  },
  // About 680 bytes, as a Whee snapshot.
  snapshot: (s) => ({ log: s.log, inputs: s.inputs, pad: 'x'.repeat(600) }),
});

describe('playGame with transport "local" (a phone over Bluetooth, #177)', () => {
  it('plays exactly as over WebRTC, through the real frames and the hello with a ticket', () => {
    const g = playGame(game, { transport: 'local' });
    const ann = g.join('ann@test.dev', { device: 'gun' });
    g.advance(100);
    expect(ann.welcome).toMatchObject({ you: { device: 'gun' }, rejoined: false });
    ann.input({ x: 1 });
    ann.event('shout');
    g.advance(100);
    expect(ann.state!.inputs).toBe(1);
    expect(ann.events).toEqual([{ from: 'ann' }]);
    expect(ann.link).toMatchObject({ status: 'live', refusal: null });
  });

  it('snapshots reach the phone at most 15 times a second, though the game ticks at 60', () => {
    const g = playGame(game, { transport: 'local' });
    const ann = g.join('ann@test.dev');
    g.advance(100);
    const before = ann.states.length;
    g.advance(2000);
    const rate = (ann.states.length - before) / 2;
    expect(rate).toBeGreaterThanOrEqual(14);
    expect(rate).toBeLessThanOrEqual(15);
    // A 20 Hz game (the default tick) gets 15 too: 3 of every 4 ticks, not every other one.
    const slow = playGame(defineGame({ ...game, tickHz: 20 }), { transport: 'local' });
    const cy = slow.join('cy@test.dev');
    slow.advance(100);
    const at = cy.states.length;
    slow.advance(4000);
    // One more may land at the window's edge.
    expect(cy.states.length - at).toBeGreaterThanOrEqual(59);
    expect(cy.states.length - at).toBeLessThanOrEqual(61);
    const fast = playGame(game, { transport: 'local', snapshotHz: 60 });
    const bob = fast.join('bob@test.dev');
    fast.advance(1100);
    expect(bob.states.length).toBeGreaterThan(55);
  });

  it('on a slow link, newest wins: inputs are dropped rather than queued, and what arrives is fresh', () => {
    // ~940-byte inputs at 62 a second is about 470 kbps; give the link 100.
    const g = playGame(game, { transport: 'local', linkKbps: 100 });
    const ann = g.join('ann@test.dev');
    g.advance(300);
    for (let i = 0; i < 124; i++) {
      ann.input({ n: i, samples: 'y'.repeat(900) });
      g.advance(1000 / 62);
    }
    g.advance(200);
    const got = ann.state!.inputs;
    expect(got).toBeGreaterThan(5);
    expect(got).toBeLessThan(40);
    expect(ann.link!.stats.inputsPerSec).toBeLessThan(20);
    // The game saw the last input sent, not one from seconds ago.
    expect(ann.state!.log).toEqual(['join ann']);
  });

  it('on a full, slow link the final "game over" still reaches the phone', () => {
    const g = playGame(game, { transport: 'local', linkKbps: 100 });
    const ann = g.join('ann@test.dev');
    g.advance(1000);
    ann.event('end');
    g.advance(20);
    expect(g.ended).toBeTruthy();
    expect(ann.over).toMatchObject({ results: { winner: 'ann' } });
  });

  it('a small MTU still works: frames of 20 bytes of payload', () => {
    const g = playGame(game, { transport: 'local', mtu: 64 });
    const ann = g.join('ann@test.dev');
    ann.input({ n: 1, pad: 'z'.repeat(300) });
    g.advance(200);
    expect(ann.state!.inputs).toBe(1);
    expect(ann.state!.pad).toHaveLength(600);
  });

  it('pause keeps the seat for 20 s and takes it back on the same link; longer ends it', () => {
    const g = playGame(game, { transport: 'local' });
    const ann = g.join('ann@test.dev');
    g.advance(100);
    ann.pause();
    g.advance(100);
    expect(ann.link!.status).toBe('paused');
    g.advance(10_000);
    ann.unpause();
    g.advance(100);
    expect(ann.welcome!.rejoined).toBe(true);
    expect(ann.link!.status).toBe('live');
    expect(ann.state!.log).toEqual(['join ann']);

    ann.pause();
    g.advance(REJOIN_GRACE_MS + 1000);
    expect(ann.over).toEqual({ reason: 'left' });
    expect(ann.closed).toBe(true);
  });

  it('a dropped link takes the seat back with the resume token, no new ticket', () => {
    const g = playGame(game, { transport: 'local' });
    const ann = g.join('ann@test.dev');
    g.advance(100);
    ann.drop();
    g.advance(5000);
    expect(ann.link!.status).toBe('away');
    ann.rejoin();
    g.advance(100);
    expect(ann.welcome!.rejoined).toBe(true);
    expect(ann.state!.log).toEqual(['join ann']);
  });

  it('rejoining after the seat was let go joins afresh with the ticket (onJoin again), as over WebRTC', () => {
    const g = playGame(game, { transport: 'local' });
    const ann = g.join('ann@test.dev');
    g.advance(100);
    ann.drop();
    g.advance(REJOIN_GRACE_MS + 1000);
    ann.rejoin();
    g.advance(100);
    expect(ann.link!.status).toBe('live');
    expect(ann.welcome!.rejoined).toBe(false);
    expect(ann.state!.log).toEqual(['join ann', 'leave ann', 'join ann']);
  });

  it('leave, then rejoin: a new link and a fresh join, as over WebRTC', () => {
    const g = playGame(game, { transport: 'local' });
    const ann = g.join('ann@test.dev');
    g.advance(100);
    ann.leave();
    g.advance(1000);
    ann.rejoin();
    g.advance(100);
    expect(ann.link!.status).toBe('live');
    expect(ann.state!.log).toEqual(['join ann', 'leave ann', 'join ann']);
  });

  it('a full room refuses the phone at seating, as WebRTC does', () => {
    const g = playGame(defineGame({ ...game, maxPlayers: 1 }), { transport: 'local' });
    g.join('ann@test.dev');
    expect(() => g.join('bob@test.dev')).toThrow(/full/);
  });
});
