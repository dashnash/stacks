/**
 * Copy the run log without losing it (#196). The clipboard can refuse (permission, an older or kiosk
 * browser, a copy not seen as a click): then the text is shown, selected, so it can be copied by
 * hand, and offered as a `.txt` download. The numbers never depend on the clipboard alone.
 */
import { useEffect, useRef, useState } from 'react';

export type CopyState = 'idle' | 'copying' | 'copied' | 'failed';

/** How long "Copied" shows before the button reads its label again. */
export const COPIED_MS = 4000;

/** Tries the clipboard; resolves to whether the text got there. Never throws. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** A `data:` link that downloads the text (where object URLs aren't available). */
export const downloadHref = (text: string) => `data:text/plain;charset=utf-8,${encodeURIComponent(text)}`;

/** An object URL for the text (revoke it), or a `data:` link where there are no object URLs. */
function fileHref(text: string): { href: string; revoke: () => void } {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
    const href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    return { href, revoke: () => URL.revokeObjectURL(href) };
  }
  return { href: downloadHref(text), revoke: () => {} };
}

export interface CopyRunLogProps {
  /** The log's text, built when pressed (`runLog.text(now, lines)`). */
  text: () => string;
  disabled?: boolean;
  /** Change it (a run's id or start time) to clear "Copied" and any shown text, e.g. on a new run. */
  resetKey?: string | number;
  /** The download's file name. Default `run-log.txt`. */
  fileName?: string;
  label?: string;
}

/**
 * The run log's Copy button. On success it says "Copied" for a few seconds; on failure it says so and
 * shows the log in a read-only, selected text box with a download link. A new `resetKey` or turning
 * `disabled` on clears both.
 */
export function CopyRunLog({ text, disabled, resetKey, fileName = 'run-log.txt', label = 'Copy the run log' }: CopyRunLogProps) {
  const [state, setState] = useState<CopyState>('idle');
  const [shown, setShown] = useState<{ text: string; href: string; n: number } | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(true);
  const pending = useRef(false);
  const revoke = useRef<() => void>(() => {});

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      revoke.current();
    };
  }, []);

  // A new run (or nothing to copy): back to the button alone.
  useEffect(() => {
    setState('idle');
    setShown(null);
    revoke.current();
    revoke.current = () => {};
  }, [resetKey, disabled]);

  // Select the text on every failed press, even when it is the same text as before.
  useEffect(() => {
    if (shown) box.current?.select();
  }, [shown]);

  useEffect(() => {
    if (state !== 'copied') return;
    const id = setTimeout(() => alive.current && setState('idle'), COPIED_MS);
    return () => clearTimeout(id);
  }, [state]);

  const press = async () => {
    if (pending.current) return;
    pending.current = true;
    setState('copying');
    const t = text();
    const ok = await copyText(t);
    pending.current = false;
    if (!alive.current) return;
    revoke.current();
    revoke.current = () => {};
    if (ok) {
      setState('copied');
      setShown(null);
      return;
    }
    const file = fileHref(t);
    revoke.current = file.revoke;
    setState('failed');
    setShown((old) => ({ text: t, href: file.href, n: (old?.n ?? 0) + 1 }));
  };

  return (
    <div className="copy-run-log">
      <button type="button" disabled={disabled || state === 'copying'} onClick={() => void press()}>
        {state === 'copied' ? 'Copied' : label}
      </button>
      {state === 'failed' && shown && (
        <div className="copy-run-log-fallback">
          <p role="alert">Couldn't copy: select the text below and copy it, or download it.</p>
          <textarea ref={box} readOnly aria-label="Run log" value={shown.text} rows={12} onFocus={(e) => e.currentTarget.select()} />
          <a href={shown.href} download={fileName}>
            Download the run log
          </a>
        </div>
      )}
    </div>
  );
}
