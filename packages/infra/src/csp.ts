import type { AppManifest, CspDirective } from '@stacks/manifest';

const DIRECTIVE_NAMES: Record<CspDirective, string> = {
  imgSrc: 'img-src',
  connectSrc: 'connect-src',
  scriptSrc: 'script-src',
  styleSrc: 'style-src',
  fontSrc: 'font-src',
  frameSrc: 'frame-src',
  mediaSrc: 'media-src',
};

/**
 * The platform's default policy (from Book Club's, without Google sign-in: apps never talk to
 * Google) plus the manifest's additions. The portal bar script is allowed from the auth origin.
 */
export function buildCsp(manifest: AppManifest, opts: { authOrigin: string; connectSrc?: string[] }): string {
  const base: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", opts.authOrigin],
    'style-src': ["'self'", "'unsafe-inline'"],
    'font-src': ["'self'"],
    'img-src': ["'self'", 'data:', 'blob:', 'https://lh3.googleusercontent.com'],
    // The platform: silent sign-in asks it from the page.
    // Plus the app's own realtime WebSocket host (the `realtime` module).
    'connect-src': ["'self'", opts.authOrigin, ...(opts.connectSrc ?? [])],
    'frame-src': ["'none'"],
    'media-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  for (const [directive, sources] of Object.entries(manifest.csp ?? {}) as [CspDirective, string[]][]) {
    const name = DIRECTIVE_NAMES[directive];
    const current = base[name]!.filter((s) => s !== "'none'");
    base[name] = [...new Set([...current, ...sources])];
  }
  return Object.entries(base)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ');
}

/**
 * The CSP header every app distribution gets from its environment's shared `AppHeaders` policy (#203).
 * It holds what a `<meta>` policy can't carry (`frame-ancestors`) and directives every app has the
 * same, including `script-src`: so any response that isn't a page with the app's meta (an SVG or XML
 * file, HTML under `assets/`, a `javascript:` URL, a `srcdoc` frame) can run only the app's own and
 * the portal's script files, never inline script, whatever the file looks like. No other fetch
 * directive: a page must pass both policies, so a `default-src` or `connect-src` here would block
 * each app's own sources from its meta. No manifest adds script sources (and once apps use this
 * policy, `AppStack` and the manifest refuse `csp.scriptSrc`), so it never narrows a page's own policy.
 */
export const appBaselineCsp = (authOrigin: string) => `script-src 'self' ${authOrigin}; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`;

/** Directives browsers ignore in a `<meta>` policy (CSP3 §3.3); dropped so they don't log a warning. */
const NOT_IN_META = new Set(['frame-ancestors', 'report-uri', 'sandbox']);

/** An app's policy (`buildCsp`) as written into its HTML: without the directives a meta can't carry. */
export function metaCsp(csp: string): string {
  return csp
    .split(';')
    .map((d) => d.trim())
    .filter((d) => d && !NOT_IN_META.has(d.split(/\s+/)[0]!.toLowerCase()))
    .join('; ');
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Elements that may come before a page's CSP meta: they load nothing. */
export const BEFORE_CSP_META = new Set(['html', 'head', 'title', 'meta']);

/** `html` with every `<!-- … -->` comment replaced by spaces of the same length. */
export const withoutComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));

/** The first element in `html` (a page's start) that isn't in `BEFORE_CSP_META`, if any. */
export function firstLoadingElement(html: string): string | undefined {
  for (const m of html.matchAll(/<([a-z][\w-]*)/gi)) if (!BEFORE_CSP_META.has(m[1]!.toLowerCase())) return m[1]!.toLowerCase();
  return undefined;
}

/**
 * Puts `<meta http-equiv="Content-Security-Policy">` right after the page's `<meta charset>`. A meta
 * policy covers only what follows it, so this throws when the page has no `<meta charset>`, or has
 * any element before it other than `<html>`, `<head>`, `<title>` and `<meta>`, rather than ship a
 * page it doesn't cover. A file with no tags at all (e.g. a search-console verification file) is
 * not a document and is returned unchanged. `file` names the page in the error.
 */
export function injectCspMeta(html: string, csp: string, file = 'index.html'): string {
  if (!/<[a-z!]/i.test(html)) return html;
  // Scanned with comments blanked out (same length, so positions still match the page).
  const scan = withoutComments(html);
  const charset = /<meta\s+charset\s*=\s*["']?[\w-]+["']?\s*\/?>/i.exec(scan);
  if (!charset) throw new Error(`${file}: no <meta charset> to put the Content-Security-Policy after (#203)`);
  const early = firstLoadingElement(scan.slice(0, charset.index));
  if (early) throw new Error(`${file}: <${early}> comes before <meta charset>; the CSP meta would not cover it (#203)`);
  if (/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy/i.test(scan)) throw new Error(`${file}: already has a Content-Security-Policy meta; the platform writes it (#203)`);
  const end = charset.index + charset[0].length;
  return `${html.slice(0, end)}<meta http-equiv="Content-Security-Policy" content="${escapeAttr(csp)}">${html.slice(end)}`;
}
