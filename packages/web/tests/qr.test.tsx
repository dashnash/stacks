import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { encodeQr, QrCode, qrPath } from '../src';

describe('the QR encoder (from Sky Shot and Mirror)', () => {
  it('picks the smallest version that fits, with finder patterns in three corners', () => {
    const qr = encodeQr('https://sky-shot.dashnash.ninja/#/gun/01JD8X2Y3Z4A5B6C7D8E9F0G1H');
    // 65 bytes: version 4 at level M holds 62, version 5 holds 84.
    expect(qr.version).toBe(5);
    expect(qr.size).toBe(37);
    for (const [x, y] of [
      [0, 0],
      [qr.size - 7, 0],
      [0, qr.size - 7],
    ])
      expect([0, 1, 2, 3, 4, 5, 6].map((i) => qr.modules[y!]![x! + i])).toEqual([true, true, true, true, true, true, true]);
    expect(() => encodeQr('x'.repeat(300))).toThrow(/too long/);
  });

  it('is version 1 for short text', () => {
    expect(encodeQr('ABCD').version).toBe(1);
  });

  it('draws one path of dark modules', () => {
    expect(qrPath([[true, false], [false, true]])).toMatch(/^M/);
  });

  it('renders as a labelled image', () => {
    render(<QrCode text="https://mirror.example/#/phone/r1" label="QR code to open it on your phone" />);
    const img = screen.getByRole('img', { name: 'QR code to open it on your phone' });
    expect(img.tagName.toLowerCase()).toBe('svg');
    expect(img.querySelector('path')?.getAttribute('d')).toMatch(/^M/);
  });
});
