/**
 * The game's lines in the run log (`docs/specs/179-shape-shift.md`, "Telemetry"): calibration
 * attempts and their failing reasons, each silhouette's verdict, pauses with their cause and length,
 * and each game's result. Numbers and words only: never a coordinate or a body measurement.
 */
import { clock } from '@stacks/body-room';
import { FEATURE_NAMES } from '../../game/angles';
import { POSES } from '../../game/poses';
import type { GameResult, GameState, PauseCause, Verdict } from '../../game/protocol';
import type { CalCheck } from '../../game/calibrate';

const CAUSE: Record<PauseCause, string> = { lost: 'tracking lost', phone: 'the phone stopped', screen: 'the screen left', desk: 'the desktop' };
const GRADE = { perfect: 'Perfect', good: 'Good', miss: 'Miss' } as const;

export function verdictLine(v: Verdict): string {
  const worst = v.worst ? `${FEATURE_NAMES[v.worst[0]]} ${v.worst[1] === null ? 'absent' : `${Math.round(v.worst[1])}°`}` : '-';
  const hold = v.hold === null ? 'no hold' : `hold ${v.hold} ms q ${v.quality?.toFixed(2)}`;
  return `#${v.i + 1} ${POSES[v.pose]?.name ?? '?'}: ${GRADE[v.grade]} +${v.points} (${hold}; worst ${worst}; decided ${v.after} ms after arrival)`;
}

export function resultLine(r: GameResult): string {
  const late = r.late.reduce((a, b) => a + b, 0);
  return `Game: ${r.score}/${r.max} · ${r.perfect} Perfect · ${r.good} Good · ${r.miss} Miss · ${r.pauses} pauses · ${r.calibrations} calibrations · ${r.seconds} s · budget ${r.budget} ms${r.standard ? ' · standard sizes' : ''} · late frames ${late}${late ? ` (by shape: ${r.late.join(' ')})` : ''}`;
}

export class GameLog {
  private lines: string[] = [];
  private pausedAt: { at: number; cause: PauseCause } | null = null;
  private calStart: number | null = null;
  private reasons = new Map<CalCheck, number>();
  private lastReason: CalCheck | undefined;
  private lagOver = false;

  constructor(private readonly start: number) {}

  private at(now: number) {
    return clock((now - this.start) / 1000);
  }

  /** The failing reason in each calibration snapshot: counted once each time it changes to it. */
  reason(why: CalCheck | undefined) {
    if (why && why !== this.lastReason) this.reasons.set(why, (this.reasons.get(why) ?? 0) + 1);
    this.lastReason = why;
  }

  phase(p: { st: GameState; pc?: PauseCause; why?: CalCheck; fail?: true }, now: number) {
    if (this.pausedAt && p.st !== 'paused') {
      this.lines.push(`${this.at(this.pausedAt.at)} paused (${CAUSE[this.pausedAt.cause]}) for ${((now - this.pausedAt.at) / 1000).toFixed(1)} s`);
      this.pausedAt = null;
    }
    if (p.st === 'calib') {
      if (p.fail) this.lines.push(`${this.at(now)} calibration didn't work after 60 s (${p.why ? `mostly: ${p.why}` : 'no check failed: nobody was in view'})`);
      else this.calStart = now;
    } else if (p.st === 'count') this.clear();
    if (p.st === 'paused') {
      this.pausedAt = { at: now, cause: p.pc ?? 'desk' };
      // A resume's T is a calibration attempt too.
      this.calStart = now;
    }
  }

  private clear() {
    this.calStart = null;
    this.reasons.clear();
    this.lastReason = undefined;
  }

  /** The room's `{ cal }`: a T passed (or standard sizes were chosen). A Resume from the desktop sends none. */
  calibrated(standard: boolean, now: number) {
    if (standard) this.lines.push(`${this.at(now)} playing with standard sizes`);
    else {
      const from = this.calStart ?? now;
      const why = [...this.reasons].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ×${n}`);
      this.lines.push(`${this.at(from)} calibrated in ${((now - from) / 1000).toFixed(1)} s${why.length ? ` (failing on the way: ${why.join(', ')})` : ''}`);
    }
    this.clear();
  }

  /** The lag check (spec, "Pacing"): logged when p95 goes over the game's budget and when it comes back. */
  lag(over: boolean, p95: number | null, budget: number, now: number) {
    if (over === this.lagOver) return;
    this.lagOver = over;
    this.lines.push(`${this.at(now)} ${over ? `lag p95 ${p95} ms is over the budget of ${budget} ms` : `lag back within the budget of ${budget} ms`}`);
  }

  verdict(v: Verdict, now: number) {
    this.lines.push(`${this.at(now)} ${verdictLine(v)}`);
  }

  over(r: GameResult, now: number) {
    this.lines.push(`${this.at(now)} ${resultLine(r)}`);
  }

  text(budget: number): string[] {
    return [`Budget: ${budget} ms`, ...this.lines];
  }
}
