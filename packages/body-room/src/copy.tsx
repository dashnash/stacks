/**
 * Copy the run log without losing it (#196). The clipboard can refuse (permission, an older or kiosk
 * browser, a copy not seen as a click): then the text is shown, selected, so it can be copied by
 * hand, and offered as a `.txt` download. The numbers never depend on the clipboard alone.
 */
import { useEffect, useRef, useState } from 'react';

export type CopyState = 'idle' | 'copied' | 'failed';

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

/** A `data:` link that downloads the text as a file (no object URL to revoke). */
export const downloadHref = (text: string) => `data:text/plain;charset=utf-8,${encodeURIComponent(text)}`;

export interface CopyRunLogProps {
  /** The log's text, built when pressed (`runLog.text(now, lines)`). */
  text: () => string;
  disabled?: boolean;
  /** The download's file name. Default `run-log.txt`. */
  fileName?: string;
  label?: string;
}

/**
 * The run log's Copy button. On success it says "Copied"; on failure it says so and shows the log in
 * a read-only, selected text box with a download link.
 */
export function CopyRunLog({ text, disabled, fileName = 'run-log.txt', label = 'Copy the run log' }: CopyRunLogProps) {
  const [state, setState] = useState<CopyState>('idle');
  const [shown, setShown] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (shown !== null) box.current?.select();
  }, [shown]);

  const press = async () => {
    const t = text();
    const ok = await copyText(t);
    setState(ok ? 'copied' : 'failed');
    setShown(ok ? null : t);
  };

  return (
    <div className="copy-run-log">
      <button type="button" disabled={disabled} onClick={() => void press()}>
        {state === 'copied' ? 'Copied' : label}
      </button>
      {state === 'failed' && shown !== null && (
        <div className="copy-run-log-fallback">
          <p role="alert">Couldn't copy: select the text below and copy it, or download it.</p>
          <textarea ref={box} readOnly aria-label="Run log" value={shown} rows={12} onFocus={(e) => e.currentTarget.select()} />
          <a href={downloadHref(shown)} download={fileName}>
            Download the run log
          </a>
        </div>
      )}
    </div>
  );
}
