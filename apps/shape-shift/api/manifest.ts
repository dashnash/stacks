import { parseManifest } from '@stacks/manifest';
import raw from '../app.manifest.json';

export const manifest = parseManifest(raw, 'apps/shape-shift/app.manifest.json');
