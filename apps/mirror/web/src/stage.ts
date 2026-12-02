import { isTracked, type BodyFrame } from '@stacks/native';
import { latencyParts, type ClockSync } from '../../game/clock';
import type { PhoneStats, ScreenSnapshot } from '../../game/protocol';
import { unpack } from '../../game/wire';
import { fadeStep, OUTLINE_HOLD_MS, STALE_MS } from './draw';
import type { RunLog } from './log';

/** Why the drawing is faded: no phone tracking, no new frame for a while, or the phone can't see the player. */
export type Faded = 'phone' | 'stale' | 'lost' | null;

/**
 * What the desktop draws, updated once per animation frame (and by the page's ticker, so it still
 * runs where there is no animation frame). A frame is new when its sequence differs from the last
 * one drawn; its capture-to-draw latency is measured then, on the room server's clock.
 */
export class Stage {
  private seq: number | null = null;
  private lastT: number | null = null;
  private heldOutline: { o: [number, number][]; at: number } | null = null;
  cur: { frame: BodyFrame; tracked: boolean; gotAt: number } | null = null;
  alpha = 0;
  faded: Faded = 'phone';
  parts: ReturnType<typeof latencyParts> | null = null;

  constructor(
    private readonly clock: ClockSync,
    private readonly log: () => RunLog | null,
  ) {}

  update(snap: ScreenSnapshot | null, t: number, phone: PhoneStats | null): void {
    const dt = this.lastT === null ? 0 : Math.max(0, t - this.lastT);
    this.lastT = t;
    const f = snap?.f;
    if (snap && f && f.s !== this.seq) {
      this.seq = f.s;
      const frame = unpack(f);
      const tracked = f.p > 0 && isTracked(frame, snap.opts.mode);
      this.cur = { frame, tracked, gotAt: t };
      if (frame.outline) this.heldOutline = { o: frame.outline, at: t };
      const drawn = this.clock.toServer(t);
      const bound = this.clock.bound !== null && phone?.bound !== null && phone?.bound !== undefined ? this.clock.bound + phone.bound : null;
      this.parts = drawn === null ? null : latencyParts(f, drawn, phone?.latency.p50 ?? null);
      this.log()?.frame(this.parts?.total ?? null, bound, tracked, t);
    }
    this.faded = !snap || snap.ph !== 'live' ? 'phone' : !this.cur || t - this.cur.gotAt > STALE_MS ? 'stale' : !this.cur.tracked ? 'lost' : null;
    this.alpha = fadeStep(this.alpha, this.faded !== null, dt);
  }

  /** The outline to draw: this frame's, or the last one for `OUTLINE_HOLD_MS` (a warm phone sends it every other frame). */
  outline(t: number): [number, number][] | null {
    if (this.cur?.frame.outline) return this.cur.frame.outline;
    return this.heldOutline && t - this.heldOutline.at <= OUTLINE_HOLD_MS ? this.heldOutline.o : null;
  }

  /** Forget everything (a new run). */
  reset() {
    this.seq = null;
    this.cur = null;
    this.heldOutline = null;
    this.parts = null;
  }
}
