import { expect, it, vi } from 'vitest';
import { playGame, type TestPlayer } from '@stacks/testing';
import { pack } from '@stacks/body-room';
import game from '../game/server';
import { asJoints, POSES, type Points } from '../game/poses';
import type { PhoneSnapshot, ScreenSnapshot, ServerEvent, Verdict } from '../game/protocol';
import { Autopilot, DEMO_SCRIPT } from '../web/src/autopilot';

/** The demo's script plays the same whatever order the shapes come in (the order is seeded from the clock). */
it('the demo’s script gives its grades in 20 orders', () => {
  const bad: string[] = [];
  for (let k = 0; k < 20; k++) {
    const spy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000 + k * 7919);
    const g = playGame(game, { maxPlayers: 3 });
    spy.mockRestore();
    const screen = g.join('a@x', { device: 'screen' }) as TestPlayer<ScreenSnapshot>;
    const phone = g.join('a@x', { device: 'phone' }) as TestPlayer<PhoneSnapshot>;
    screen.event({ opts: { mode: 'full' } });
    phone.event({ status: 'live' });
    const pilot = new Autopilot('full', DEMO_SCRIPT);
    let now = 0;
    let seq = 0;
    while (screen.state?.g.st !== 'over' && now < 200_000) {
      const p: Points = pilot.points(phone.state?.g ?? null, now);
      const has = Object.keys(p).length > 0;
      phone.input(pack({ t: 0, ms: 0, size: { w: 720, h: 1280 }, people: has ? 1 : 0, joints: has ? asJoints(p) : {} }, seq++, now - 90));
      g.advance(33);
      now += 33;
    }
    const v = (screen.events as ServerEvent[]).filter((e) => 'verdict' in e).map((e) => (e as { verdict: Verdict }).verdict);
    const want = { 2: 'good', 5: 'miss', 6: 'perfect', 9: 'miss' } as Record<number, string>;
    for (const [i, gr] of Object.entries(want)) if (v[+i]?.grade !== gr) bad.push(`k${k} #${i} ${POSES[v[+i]!.pose]!.id} ${v[+i]!.grade} want ${gr} q${v[+i]!.quality} worst ${v[+i]!.worst}`);
    if (v[3]?.grade === 'miss') bad.push(`k${k} #3 wristDrop ${POSES[v[3]!.pose]!.id} miss`);
  }
  expect(bad).toEqual([]);
});
