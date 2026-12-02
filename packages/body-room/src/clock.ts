/**
 * Each page's clock against the room server's (`docs/specs/179-mirror.md`, "Latency"; ported from Mirror). A page
 * sends `{ ping: c }` with its own time; the server answers `{ pong: { c, s } }` with its own.
 * Per exchange: `rtt = now - c` and `offset = s + rtt / 2 - now` (server = local + offset). The
 * true offset lies within ± rtt/2 of that, whatever the path's asymmetry, so the exchange with the
 * smallest round trip in the last 30 s is kept (NTP's rule) and its rtt/2 is the error bound.
 */

/** Samples older than this are forgotten (keeps clock drift under a millisecond). */
export const CLOCK_WINDOW_MS = 30_000;
/** On joining: five pings 200 ms apart, then one a second. */
export const PING_FAST = { count: 5, everyMs: 200 } as const;
export const PING_EVERY_MS = 1000;

interface Sample {
  at: number;
  rtt: number;
  offset: number;
}

export class ClockSync {
  private samples: Sample[] = [];

  /** A pong: `c` is the ping's local time, `s` the server's time, `now` local time on arrival. */
  add(c: number, s: number, now: number): void {
    if (!Number.isFinite(c) || !Number.isFinite(s) || c > now || now - c > 10_000) return;
    const rtt = now - c;
    this.samples.push({ at: now, rtt, offset: s + rtt / 2 - now });
    // Keep the window, but never drop the last sample: an old estimate beats none.
    while (this.samples.length > 1 && now - this.samples[0]!.at > CLOCK_WINDOW_MS) this.samples.shift();
  }

  private best(): Sample | null {
    let b: Sample | null = null;
    for (const s of this.samples) if (!b || s.rtt < b.rtt) b = s;
    return b;
  }

  /** Server time minus local time, ms; null before the first pong. */
  get offset(): number | null {
    return this.best()?.offset ?? null;
  }

  /** The offset's error bound, ms (half the best round trip). */
  get bound(): number | null {
    const b = this.best();
    return b ? b.rtt / 2 : null;
  }

  /** The best round trip in the window, ms. */
  get rtt(): number | null {
    return this.best()?.rtt ?? null;
  }

  /** A local time on the server's clock (null before the first pong). */
  toServer(local: number): number | null {
    const o = this.offset;
    return o === null ? null : local + o;
  }

  reset(): void {
    this.samples = [];
  }
}

/** Nearest rank: a value that was really measured. */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

/**
 * One frame's path, all on the server's clock: captured (`tc`), handed to the phone's page
 * (`tc + ms`), reached the server (`at`), drawn on the desktop (`drawn`).
 */
export function latencyParts(f: { tc: number; at: number }, drawn: number, phoneMs: number | null) {
  const total = drawn - f.tc;
  const onPhone = phoneMs;
  const toServer = onPhone === null ? f.at - f.tc : f.at - f.tc - onPhone;
  const toDraw = drawn - f.at;
  return { total, onPhone, toServer, toDraw };
}
