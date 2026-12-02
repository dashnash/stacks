/**
 * The demo's pretend player (`docs/specs/179-shape-shift.md`, "Demo mode and tests"): it reads the
 * phone's snapshot and says which synthetic pose to strike, for `fakeBody().set`. It holds a T to
 * calibrate, start and resume, rests between silhouettes, and strikes each one about a second before
 * it arrives. A script makes some go wrong on purpose, so the demo shows every case. Synthetic
 * figures only: never a recording of a real person.
 */
import type { BodyMode } from '@stacks/native';
import type { PhoneSnapshot } from '../../game/protocol';
import { figure, POSES, T_POSE, targetsFor, type Points, type Targets } from '../../game/poses';
import { MODE_FEATURES } from '../../game/angles';

/** What goes wrong at a silhouette (by index): a wrong pose, too late, slightly off, a wrist dropping one frame in three, stepping out of view. */
export type Slip = 'wrong' | 'late' | 'off' | 'wristDrop' | 'away';
export type Script = Partial<Record<number, Slip>>;

/** The demo's script: hits, two misses, a Good, a flaky wrist and a pause. */
export const DEMO_SCRIPT: Script = { 2: 'off', 3: 'wristDrop', 5: 'wrong', 6: 'away', 9: 'late' };

/** Strike this long before the arrival (inside every window). */
export const STRIKE_MS = 1100;
/** Too late: only this long before the arrival (the hold can't reach 400 ms). */
export const LATE_MS = 120;
/** How long `away` stays out of view (past the 1.5 s pause). */
export const AWAY_MS = 2500;

const REST: Targets = { lUpper: 20, lFore: 15, rUpper: -20, rFore: -15, shoulders: 0, torso: 180, lThigh: 0, lShin: 0, rThigh: 0, rShin: 0 };

export class Autopilot {
  private awayUntil: number | null = null;
  private awayDone = new Set<number>();
  private n = 0;

  constructor(
    private readonly mode: BodyMode,
    private readonly script: Script = {},
    /** Hold a T on the results screen too (another game). */
    private readonly again = false,
  ) {}

  private pose(t: Targets): Points {
    return figure(t, this.mode);
  }

  private targets(pose: number): Targets {
    return targetsFor(POSES[pose]!, this.mode) ?? targetsFor(POSES[T_POSE]!, this.mode)!;
  }

  /** The points to strike now (an empty object: nobody in view). */
  points(g: PhoneSnapshot['g'] | null, now: number): Points {
    this.n++;
    if (this.awayUntil !== null) {
      if (now < this.awayUntil) return {};
      this.awayUntil = null;
    }
    if (!g) return this.pose(REST);
    switch (g.st) {
      case 'lobby':
      case 'calib':
      case 'paused':
        return this.pose(this.targets(T_POSE));
      case 'over':
        return this.pose(this.again ? this.targets(T_POSE) : REST);
      case 'count':
        return this.pose(REST);
      case 'play':
        break;
    }
    const next = g.next;
    if (!next) return this.pose(REST);
    const [pose, until, i] = next;
    const slip = this.script[i];
    if (slip === 'away' && !this.awayDone.has(i) && until <= AWAY_MS) {
      this.awayDone.add(i);
      this.awayUntil = now + AWAY_MS;
      return {};
    }
    if (until > (slip === 'late' ? LATE_MS : STRIKE_MS)) return this.pose(REST);
    if (slip === 'wrong') return this.pose(this.targets(pose === T_POSE ? T_POSE + 2 : T_POSE));
    if (slip === 'off') {
      // Three features 28° off: each scores 0.6, so the hold is Good, not Perfect.
      const t = { ...this.targets(pose) };
      for (const f of MODE_FEATURES[this.mode].slice(0, 3)) t[f] = (t[f] ?? 0) + 28;
      return this.pose(t);
    }
    const pts = this.pose(this.targets(pose));
    if (slip === 'wristDrop' && this.n % 3 === 0) delete pts.rightWrist;
    return pts;
  }
}
