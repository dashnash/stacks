import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CopyRunLog, copyText, downloadHref } from '../src/react';

const LOG = 'Conductor run log (#198)\nlatency p95 120 ms';

function clipboard(writeText: ((t: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, 'clipboard', { value: writeText ? { writeText } : undefined, configurable: true });
}

afterEach(() => clipboard(undefined));

describe('copyText (#196)', () => {
  it('says whether the clipboard took it, and never throws', async () => {
    const write = vi.fn(async () => {});
    clipboard(write);
    expect(await copyText('x')).toBe(true);
    expect(write).toHaveBeenCalledWith('x');
    clipboard(async () => Promise.reject(new DOMException('no', 'NotAllowedError')));
    expect(await copyText('x')).toBe(false);
    clipboard(undefined);
    expect(await copyText('x')).toBe(false);
  });

  it('downloads the text as plain text', () => {
    expect(decodeURIComponent(downloadHref('a b\n#1').split(',')[1] ?? '')).toBe('a b\n#1');
  });
});

describe('CopyRunLog', () => {
  it('says Copied when the clipboard takes it, and shows no text', async () => {
    const write = vi.fn(async () => {});
    clipboard(write);
    render(<CopyRunLog text={() => LOG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy the run log' }));
    await screen.findByRole('button', { name: 'Copied' });
    expect(write).toHaveBeenCalledWith(LOG);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('when the clipboard refuses, says so and shows the text selected, with a download', async () => {
    clipboard(async () => Promise.reject(new Error('denied')));
    render(<CopyRunLog text={() => LOG} fileName="conductor.txt" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy the run log' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't copy");
    const box = screen.getByRole('textbox', { name: 'Run log' }) as HTMLTextAreaElement;
    expect(box.value).toBe(LOG);
    expect(box.readOnly).toBe(true);
    await waitFor(() => expect([box.selectionStart, box.selectionEnd]).toEqual([0, LOG.length]));
    const link = screen.getByRole('link', { name: 'Download the run log' });
    expect(link).toHaveAttribute('download', 'conductor.txt');
    expect(screen.getByRole('button', { name: 'Copy the run log' })).toBeInTheDocument();
  });

  it('shows the text when there is no clipboard at all', async () => {
    render(<CopyRunLog text={() => LOG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy the run log' }));
    expect((await screen.findByRole('textbox')) as HTMLTextAreaElement).toHaveValue(LOG);
  });

  it('builds the text when pressed, and can be disabled', async () => {
    clipboard(vi.fn(async () => {}));
    const text = vi.fn(() => LOG);
    const { rerender } = render(<CopyRunLog text={text} disabled />);
    expect(screen.getByRole('button')).toBeDisabled();
    expect(text).not.toHaveBeenCalled();
    rerender(<CopyRunLog text={text} />);
    fireEvent.click(screen.getByRole('button'));
    await screen.findByRole('button', { name: 'Copied' });
    expect(text).toHaveBeenCalledOnce();
  });

  it('clears Copied and the shown text when the run changes', async () => {
    clipboard(vi.fn(async () => {}));
    const { rerender } = render(<CopyRunLog text={() => LOG} resetKey={1} />);
    fireEvent.click(screen.getByRole('button'));
    await screen.findByRole('button', { name: 'Copied' });
    rerender(<CopyRunLog text={() => LOG} resetKey={2} />);
    expect(screen.getByRole('button', { name: 'Copy the run log' })).toBeInTheDocument();

    clipboard(async () => Promise.reject(new Error('denied')));
    fireEvent.click(screen.getByRole('button'));
    await screen.findByRole('textbox');
    rerender(<CopyRunLog text={() => LOG} resetKey={3} />);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('selects the text again on a second failed press, and ignores a press while one is pending', async () => {
    let fail!: () => void;
    const write = vi.fn(() => new Promise<void>((_, reject) => (fail = () => reject(new Error('denied')))));
    clipboard(write);
    render(<CopyRunLog text={() => LOG} />);
    const button = screen.getByRole('button');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(write).toHaveBeenCalledOnce();
    fail();
    const box = (await screen.findByRole('textbox')) as HTMLTextAreaElement;
    box.setSelectionRange(0, 0);
    fireEvent.click(screen.getByRole('button'));
    fail();
    await waitFor(() => {
      const again = screen.getByRole('textbox') as HTMLTextAreaElement;
      expect([again.selectionStart, again.selectionEnd]).toEqual([0, LOG.length]);
    });
  });
});
