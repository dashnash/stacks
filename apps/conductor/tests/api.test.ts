import { describe, expect, it } from 'vitest';
import { createTestHarness } from '@stacks/testing';
import { manifest } from '../api/manifest';
import { routes } from '../api/routes';

const harness = () => createTestHarness({ manifest, routes });
const MAX = { email: 'max@x.dev', name: 'Max' };

describe(`${manifest.name} API`, () => {
  it('lets a member start a room and find it by code; signed out, no', async () => {
    const t = harness();
    expect((await t.call('POST', '/rooms', { body: {} })).status).toBe(401);
    const made = await t.call('POST', '/rooms', { as: MAX, role: 'MEMBER', body: { name: 'Conductor' } });
    expect(made.status).toBe(201);
    await t.games.open(made.body.room.id);
    const found = await t.call('GET', `/rooms/by-code/${made.body.room.code}`, { as: MAX, role: 'MEMBER' });
    expect(found.body.room.id).toBe(made.body.room.id);
  });

  it('gives one person a screen seat and a phone seat', async () => {
    const t = harness();
    const { body } = await t.call('POST', '/rooms', { as: MAX, role: 'MEMBER', body: {} });
    await t.games.open(body.room.id);
    const screen = await t.call('POST', `/rooms/${body.room.id}/join`, { as: MAX, role: 'MEMBER', body: { device: 'screen' } });
    const phone = await t.call('POST', `/rooms/${body.room.id}/join`, { as: MAX, role: 'MEMBER', body: { device: 'phone' } });
    expect([screen.status, phone.status]).toEqual([200, 200]);
    expect(phone.body.player.id).not.toBe(screen.body.player.id);
  });

  it('keeps a session’s results on the room once it ends', async () => {
    const t = harness();
    const { body } = await t.call('POST', '/rooms', { as: MAX, role: 'MEMBER', body: {} });
    await t.games.open(body.room.id);
    const results = { v: 1, startedAt: 0, sessions: [{ mode: 'full', seconds: 70, pieces: 1, sections: 3, gestures: { begin: 1, sweep: 2, crescendo: 1, sustain: 0, rest: 1, next: 0 }, pauses: 0 }], sound: { p50: 120, p95: 160, max: 200, base: 0.01, output: null }, particles: { min: 1500, max: 1500 }, telemetry: null };
    await t.games.end(body.room.id, 'finished', results);
    const room = await t.call('GET', `/rooms/${body.room.id}`, { as: MAX, role: 'MEMBER' });
    expect(room.body.room).toMatchObject({ status: 'ended', results });
  });
});
