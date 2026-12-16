import { describe, expect, it, vi } from 'vitest';
import { roomKeys } from '@stacks/api';
import { defineGame, REJOIN_GRACE_MS, type PlayerLink } from '../src/index';
import { game, ROOM, settle, setup } from './helpers';

const ANN = 'u_ann';
const BOB = 'u_bob';

/** A link from a phone that arrived without signaling: records what the server sent. */
function phoneLink() {
  const sent = { state: [] as unknown[], events: [] as Record<string, unknown>[], closed: false };
  const link: PlayerLink = {
    state: (json) => sent.state.push(JSON.parse(json)),
    event: (json) => sent.events.push(JSON.parse(json)),
    close: () => void (sent.closed = true),
  };
  return { link, sent };
}

describe('RoomServer.admit (a phone over Bluetooth, #177)', () => {
  it('seats a phone whose join ticket is good, exactly as a WebRTC offer would, and hands it a resume token', async () => {
    const t = await setup();
    await t.server.start();
    const { link, sent } = phoneLink();
    const r = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, link);
    expect('connection' in r && r.player).toEqual({ id: `${ANN}~gun`, userId: ANN, device: 'gun', name: 'Ann' });
    expect('resume' in r && r.resume).toMatch(/^sgr1\./);
    expect(t.server.host!.players.map((p) => p.id)).toEqual([`${ANN}~gun`]);
    expect(sent.events[0]).toMatchObject({ welcome: { you: { id: `${ANN}~gun` }, rejoined: false } });
    if ('connection' in r) r.connection.input(JSON.stringify({ i: { x: 1 } }));
    t.advance(50);
    expect((sent.state.at(-1) as { s: { seen: string[] } }).s.seen).toEqual(['join Ann', 'input Ann {"x":1}']);
  });

  it('refuses a device without a valid ticket at seating: forged, for another room, junk, or expired', async () => {
    const t = await setup();
    await t.server.start();
    const forged = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { key: 'someone-elses-key' }) }, phoneLink().link);
    const otherRoom = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { roomId: 'another-room' }) }, phoneLink().link);
    const junk = await t.server.admit({ ticket: 'sgt1.e30.AAAA' }, phoneLink().link);
    const notAString = await t.server.admit({ ticket: 42 } as unknown as { ticket: string }, phoneLink().link);
    const old = await t.ticket(ANN, 'Ann');
    t.clock.wall += 61_000;
    const expired = await t.server.admit({ ticket: old }, phoneLink().link);
    expect([forged, otherRoom, junk, notAString]).toEqual([{ refused: 'forged' }, { refused: 'forged' }, { refused: 'forged' }, { refused: 'forged' }]);
    expect(expired).toEqual({ refused: 'ticket' });
    expect(t.server.host!.players).toEqual([]);
  });

  it('turns a phone away from a full room, past the seats per person, or after the game', async () => {
    const t = await setup({ game: defineGame({ ...game, maxPlayers: 2, maxSeatsPerUser: 1 }) });
    await t.server.start();
    await t.store.put({ ...roomKeys.player(ROOM, `${ANN}~gun`), id: `${ANN}~gun` });
    expect(await t.server.admit({ ticket: await t.ticket(ANN, 'Ann') }, phoneLink().link)).toHaveProperty('connection');
    expect(await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, phoneLink().link)).toEqual({ refused: 'seats' });
    // The seat the API handed out but the game turned away doesn't keep counting.
    await settle();
    expect(await t.store.get(roomKeys.player(ROOM, `${ANN}~gun`).PK, roomKeys.player(ROOM, `${ANN}~gun`).SK)).toBeUndefined();
    expect(await t.server.admit({ ticket: await t.ticket(BOB, 'Bob') }, phoneLink().link)).toHaveProperty('connection');
    expect(await t.server.admit({ ticket: await t.ticket('u_cy', 'Cy') }, phoneLink().link)).toEqual({ refused: 'full' });
    t.server.stop();
    expect(await t.server.admit({ ticket: await t.ticket('u_cy', 'Cy') }, phoneLink().link)).toEqual({ refused: 'ended' });
  });

  it('shares the connection rate limits with WebRTC offers', async () => {
    const t = await setup();
    await t.server.start();
    const results = [];
    for (let i = 0; i < 7; i++) results.push(await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, phoneLink().link));
    expect(results.slice(0, 6).every((r) => 'connection' in r)).toBe(true);
    expect(results[6]).toEqual({ refused: 'busy' });
  });

  it('a resume token takes the seat back within its grace, with no onLeave or onJoin, and nothing else', async () => {
    const t = await setup();
    await t.server.start();
    const first = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, phoneLink().link);
    if (!('connection' in first)) throw new Error('not seated');
    first.connection.dropped();
    t.advance(REJOIN_GRACE_MS - 1000);
    const back = phoneLink();
    const again = await t.server.admit({ resume: first.resume }, back.link);
    expect(again).toHaveProperty('connection');
    expect(back.sent.events[0]).toMatchObject({ welcome: { rejoined: true } });
    t.advance(50);
    expect((back.sent.state.at(-1) as { s: { seen: string[] } }).s.seen).toEqual(['join Ann']);
    // Not a ticket, and not for anything but its own seat on this server.
    expect(await t.server.admit({ ticket: first.resume }, phoneLink().link)).toEqual({ refused: 'forged' });
    expect(await t.server.admit({ resume: 'sgr1.e30.AAAA' }, phoneLink().link)).toEqual({ refused: 'ticket' });
    const other = await setup();
    await other.server.start();
    expect(await other.server.admit({ resume: first.resume }, phoneLink().link)).toEqual({ refused: 'ticket' });
  });

  it('a resume token is no good once the seat is let go: the room keeps its count of seats', async () => {
    const t = await setup();
    await t.server.start();
    const first = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, phoneLink().link);
    if (!('connection' in first)) throw new Error('not seated');
    first.connection.dropped();
    t.advance(REJOIN_GRACE_MS + 100);
    expect(t.server.host!.players).toEqual([]);
    expect(await t.server.admit({ resume: first.resume }, phoneLink().link)).toEqual({ refused: 'ticket' });
  });

  it('when the room ends, a paused phone (link up, no connection) is told "game over" and hung up too', async () => {
    const t = await setup();
    await t.server.start();
    const { link, sent } = phoneLink();
    const r = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, link);
    if (!('connection' in r)) throw new Error('not seated');
    r.connection.dropped();
    t.server.host!.end('time_limit');
    await vi.waitFor(() => expect(sent.closed).toBe(true));
    expect(sent.events.filter((e) => 'over' in e)).toMatchObject([{ over: { reason: 'time_limit' } }]);
  });

  it('taking the seat back with the ticket starts a new epoch too: a token caught before it is no good', async () => {
    const t = await setup();
    await t.server.start();
    const first = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, phoneLink().link);
    if (!('connection' in first)) throw new Error('not seated');
    first.connection.dropped();
    const byTicket = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, phoneLink().link);
    if (!('connection' in byTicket)) throw new Error('not seated by ticket');
    byTicket.connection.dropped();
    expect(await t.server.admit({ resume: first.resume }, phoneLink().link)).toEqual({ refused: 'ticket' });
    expect(await t.server.admit({ resume: byTicket.resume }, phoneLink().link)).toHaveProperty('connection');
  });

  it('a resume rotates the token: the one it used (it crossed the radio) stops working once the new one is used', async () => {
    const t = await setup();
    await t.server.start();
    const first = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, phoneLink().link);
    if (!('connection' in first)) throw new Error('not seated');
    first.connection.dropped();
    const back = await t.server.admit({ resume: first.resume }, phoneLink().link);
    if (!('connection' in back)) throw new Error('not resumed');
    expect(back.resume).not.toBe(first.resume);
    back.connection.dropped();
    // The new token never reached the phone (the link dropped first): the one it has still works...
    const lost = await t.server.admit({ resume: first.resume }, phoneLink().link);
    if (!('connection' in lost)) throw new Error('the previous token should still work');
    lost.connection.dropped();
    // ...once: a replay of it (a rogue that caught it over the air) is no good.
    expect(await t.server.admit({ resume: first.resume }, phoneLink().link)).toEqual({ refused: 'ticket' });
    // ...until a newer one is used: then the ones before it are no good.
    const third = await t.server.admit({ resume: lost.resume }, phoneLink().link);
    if (!('connection' in third)) throw new Error('not resumed');
    third.connection.dropped();
    expect(await t.server.admit({ resume: first.resume }, phoneLink().link)).toEqual({ refused: 'ticket' });
    expect(await t.server.admit({ resume: back.resume }, phoneLink().link)).toEqual({ refused: 'ticket' });
    expect(await t.server.admit({ resume: third.resume }, phoneLink().link)).toHaveProperty('connection');
  });

  it('a resume token from an earlier time in a seat is no good once the seat was let go and taken again', async () => {
    const t = await setup();
    await t.server.start();
    const first = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, phoneLink().link);
    if (!('connection' in first)) throw new Error('not seated');
    first.connection.dropped();
    t.advance(REJOIN_GRACE_MS + 100);
    const again = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, phoneLink().link);
    if (!('connection' in again)) throw new Error('not seated again');
    // The same seat id is in the room again, but the old token was for its earlier occupancy.
    expect(await t.server.admit({ resume: first.resume }, phoneLink().link)).toEqual({ refused: 'ticket' });
    again.connection.dropped();
    expect(await t.server.admit({ resume: again.resume }, phoneLink().link)).toHaveProperty('connection');
  });

  it('when a phone\'s seat is let go (away past the grace, or it left), its link hears "game over" and is closed', async () => {
    const t = await setup();
    await t.server.start();
    const { link, sent } = phoneLink();
    const r = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, link);
    if (!('connection' in r)) throw new Error('not seated');
    // Paused: the link stays up but the seat's grace runs.
    r.connection.dropped();
    t.advance(REJOIN_GRACE_MS + 100);
    expect(sent.events.at(-1)).toEqual({ over: { reason: 'left' } });
    await settle();
    expect(sent.closed).toBe(true);
  });

  it('a link it forgot (closed by the transport) is not told anything later', async () => {
    const t = await setup();
    await t.server.start();
    const { link, sent } = phoneLink();
    const r = await t.server.admit({ ticket: await t.ticket(ANN, 'Ann', { device: 'gun' }) }, link);
    if (!('connection' in r)) throw new Error('not seated');
    r.connection.dropped();
    t.server.forgetLink(`${ANN}~gun`, link);
    t.advance(REJOIN_GRACE_MS + 100);
    expect(sent.events.some((e) => 'over' in e)).toBe(false);
  });

  it('refuses before the room has started', async () => {
    const t = await setup();
    expect(await t.server.admit({ ticket: await t.ticket(ANN, 'Ann') }, phoneLink().link)).toEqual({ refused: 'error' });
  });
});
