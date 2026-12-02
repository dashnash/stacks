import { useMemo } from 'react';
import { encodeQr, qrPath } from './qr';

/**
 * A QR code as an SVG (black on a white quiet zone), e.g. the link a phone scans to join a room.
 * `label` is its accessible name. Throws for text over 213 bytes (`encodeQr`).
 */
export function QrCode({ text, label, quiet = 4, className = 'qr' }: { text: string; label: string; quiet?: number; className?: string }) {
  const qr = useMemo(() => encodeQr(text), [text]);
  return (
    <svg className={className} viewBox={`${-quiet} ${-quiet} ${qr.size + quiet * 2} ${qr.size + quiet * 2}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect x={-quiet} y={-quiet} width={qr.size + quiet * 2} height={qr.size + quiet * 2} fill="#fff" />
      <path d={qrPath(qr.modules)} fill="#000" />
    </svg>
  );
}
