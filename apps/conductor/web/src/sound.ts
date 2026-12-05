/**
 * The page's one audio context. Browsers start a page's sound only from a user gesture
 * (`docs/specs/198-conductor.md`, "Starting the sound"), so it is made inside a click: Start on the
 * home page, or "Turn on sound" on the desktop. The desktop takes it from here.
 */
import { startContext } from './audio';

let ctx: AudioContext | null = null;

/** Make (or resume) the context. Call only from a click handler. Null: no Web Audio here. */
export function primeSound(): AudioContext | null {
  if (ctx && ctx.state !== 'closed') {
    void ctx.resume().catch(() => {});
    return ctx;
  }
  ctx = startContext();
  return ctx;
}

/** The context made by a click, if any. */
export const soundContext = () => (ctx && ctx.state !== 'closed' ? ctx : null);

/** Tests: forget it. */
export function forgetSound() {
  ctx = null;
}
