/**
 * The phone's side of a body room, as both pages and the server see it: its statuses, its stats
 * event, the settings the desktop picks for it, and the words each page shows (ported from Mirror,
 * `docs/specs/179-mirror.md`, "Roles and pairing" and "Errors, explained").
 */
import type { BodyMode, BodyStats } from '@stacks/native';

/** Device labels (`useGameRoom(roomId, { device })`). */
export const DEVICE = { screen: 'screen', phone: 'phone' } as const;

/** The phone is `away` after this long with nothing from it (it pings every second). */
export const AWAY_MS = 3000;
/**
 * How long a room should wait after its screen seat is gone (the runtime lets a seat go 20 s after
 * it drops) before ending: a phone left tracking would otherwise hold the room open until `maxHours`.
 */
export const SCREEN_GONE_END_MS = 60_000;

/** What the desktop chooses for the phone. */
export interface BodyOpts {
  mode: BodyMode;
  outline: boolean;
  preview: 'inset' | 'full';
}
export const DEFAULT_OPTS: BodyOpts = { mode: 'upper', outline: true, preview: 'inset' };

/**
 * The phone's state, as the desktop shows it. `none`: no phone has joined; `starting`: it joined
 * and is asking for the camera; `old`: DashyHQ before 1.2.0; `denied`: camera access is off;
 * `away`: nothing from it for `AWAY_MS`.
 */
export type PhoneStatus = 'none' | 'starting' | 'live' | 'paused' | 'stopped' | 'unsupported' | 'old' | 'denied' | 'forbidden' | 'failed' | 'away';
export const PHONE_STATUSES: readonly PhoneStatus[] = ['none', 'starting', 'live', 'paused', 'stopped', 'unsupported', 'old', 'denied', 'forbidden', 'failed', 'away'];
/** What a phone may report about itself (the server works out `none` and `away`). */
export type ReportedStatus = Exclude<PhoneStatus, 'none' | 'away'>;

/** The phone's stats event: the app's `onStats` plus what the phone's page measured. */
export interface PhoneStats extends BodyStats {
  /** Frames reaching the phone's page in the last second. */
  page: number;
  /** The phone's clock error bound, ms (half its best round trip). */
  bound: number | null;
  /** The phone's best round trip to the server, ms. */
  rtt: number | null;
  /** DashyHQ's version (`app.info`). */
  app?: string;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nullable = (v: unknown) => v === null || fin(v);
const pair = (v: unknown) => isObj(v) && nullable(v.p50) && nullable(v.p95);
const STATES = ['running', 'paused', 'interrupted'];
const THERMAL = ['nominal', 'fair', 'serious', 'critical'];
const DROPS = ['late', 'outOfBuffers', 'discontinuity', 'other', 'failed'];

/** Settings from the desktop (a browser): only known values, else null. */
export function validOpts(v: unknown): Partial<BodyOpts> | null {
  if (!isObj(v)) return null;
  const out: Partial<BodyOpts> = {};
  if (v.mode !== undefined) {
    if (v.mode !== 'upper' && v.mode !== 'full') return null;
    out.mode = v.mode;
  }
  if (v.outline !== undefined) {
    if (typeof v.outline !== 'boolean') return null;
    out.outline = v.outline;
  }
  if (v.preview !== undefined) {
    if (v.preview !== 'inset' && v.preview !== 'full') return null;
    out.preview = v.preview;
  }
  return out;
}

/** Stats are relayed to the screen, which reads every field: only the full shape, of modest size, goes through. */
export function validStats(v: unknown): PhoneStats | null {
  if (!isObj(v) || !STATES.includes(v.state as string) || !THERMAL.includes(v.thermal as string) || typeof v.outline !== 'boolean') return null;
  if (![v.hz, v.level, v.captured, v.processed, v.tracked, v.page].every(fin) || !nullable(v.bound) || !nullable(v.rtt)) return null;
  if (!pair(v.latency) || !pair(v.vision) || !isObj(v.drops) || !Object.values(v.drops).every(fin)) return null;
  if (!DROPS.every((k) => fin((v.drops as Record<string, unknown>)[k]))) return null;
  if (v.app !== undefined && (typeof v.app !== 'string' || v.app.length > 32)) return null;
  if (JSON.stringify(v).length > 1500) return null;
  return v as unknown as PhoneStats;
}

/** A `NativeError` from `native.body`, as a status. `inApp`: `native.available` (an older DashyHQ, not a browser). */
export function statusOf(e: { code?: string; message?: string }, inApp: boolean): ReportedStatus {
  if (e.code === 'unsupported') return inApp ? 'old' : 'unsupported';
  if (e.code === 'forbidden') return /camera/i.test(e.message ?? '') ? 'denied' : 'forbidden';
  if (e.code === 'cancelled') return 'stopped';
  return 'failed';
}

/** What the phone says for each state (`app`: the app's name). */
export function phoneSays(app: string, status: ReportedStatus | null, message?: string): string | null {
  switch (status) {
    case 'unsupported':
      return `${app} needs the DashyHQ app on an iPhone. Open this link in DashyHQ.`;
    case 'old':
      return 'This DashyHQ is too old for body tracking. Update DashyHQ (1.2.0 or newer).';
    case 'denied':
      return 'Camera access is off. Turn on Camera for DashyHQ in Settings, then Start again.';
    case 'forbidden':
      return `DashyHQ didn't let ${app} track you${message ? ` (“${message}”)` : ''}.`;
    case 'stopped':
      return 'Stopped. Start again when you are ready.';
    case 'failed':
      return `The camera is in use or failed${message ? `: ${message}` : ''}.`;
    default:
      return null;
  }
}

/** What the desktop says about the phone (`app`: the app's name). */
export function screenSays(app: string, ph: PhoneStatus, msg?: string): string | null {
  switch (ph) {
    case 'none':
      return "Scan the code with your iPhone's camera and open it in DashyHQ.";
    case 'starting':
      return 'Your phone is starting the camera…';
    case 'paused':
      return 'The phone is paused (DashyHQ is in the background).';
    case 'stopped':
      return 'Stopped from the phone.';
    case 'unsupported':
      return `Your phone opened ${app} in a browser. Open the link in the DashyHQ app instead.`;
    case 'old':
      return "Your phone's DashyHQ is too old for body tracking. Update DashyHQ (1.2.0 or newer).";
    case 'denied':
      return 'Camera access is off on the phone. Turn on Camera for DashyHQ in Settings, then Start again.';
    case 'forbidden':
      return `DashyHQ didn't let ${app} track you${msg ? ` (“${msg}”)` : ''}.`;
    case 'failed':
      return `The phone's camera is in use or failed${msg ? `: ${msg}` : ''}.`;
    case 'away':
      return "Phone disconnected: reconnecting… If it doesn't come back, scan again.";
    default:
      return null;
  }
}

/** The someone-else's-room line, for either page. */
export const notYoursSays = (app: string) => `This is someone else's ${app}. Start your own on a desktop.`;
