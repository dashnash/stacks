import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain .mjs script, no types
import { cspMetaOf, escapeCommand, plan, runChecks, summary, targetsFromOutputs } from '../smoke.mjs';

const portal = 'https://auth.test.example';
/** What a deploy outputs (#203): each app's CSP meta and header, the portal's CSP. */
const CSP = { meta: "default-src 'self'", header: "default-src 'self'; frame-ancestors 'none'", portal: "default-src 'self'; script-src 'self'; frame-ancestors 'none'" };
const outputs = {
  'stacks-test-platform': { PortalURL: `${portal}/`, PortalCsp: CSP.portal },
  'stacks-test-app-pantry': { SiteURL: 'https://pantry.test.example', ContentBucketName: 'x', CspMeta: CSP.meta, CspHeader: CSP.header },
  'stacks-test-app-hello': { SiteURL: 'https://hello.test.example', CspMeta: CSP.meta, CspHeader: CSP.header },
  'stacks-test-legacy-redirect': {},
};

type Reply = { status: number; body?: unknown; location?: string; headers?: Record<string, string>; html?: string } | Error;
/** A fetch stub: `routes[url]` is one reply, or a list replayed in order (the last one repeats). */
function stub(routes: Record<string, Reply | Reply[]>) {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    const key = Object.keys(routes).find((k) => url === k || (k.endsWith('*') && url.startsWith(k.slice(0, -1))));
    if (!key) throw new Error(`unexpected ${url}`);
    const list = [routes[key]].flat();
    const n = calls.filter((c) => c === url).length - 1;
    const r = list[Math.min(n, list.length - 1)]!;
    if (r instanceof Error) throw r;
    return {
      status: r.status,
      headers: { get: (h: string) => (h.toLowerCase() === 'location' ? (r.location ?? null) : (r.headers?.[h.toLowerCase()] ?? null)) },
      json: async () => r.body,
      text: async () => r.html ?? '',
    };
  };
  return { fetch, calls };
}

const healthy = (extra = {}) => ({ status: 200, body: { ok: true, ...extra } });
const SECURITY = { 'strict-transport-security': 'max-age=31536000', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'strict-origin-when-cross-origin' };
const metaTag = (csp: string) => `<meta http-equiv="Content-Security-Policy" content="${csp.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`;
/** An HTML page as CloudFront serves it: the security headers, a CSP header, and optionally a CSP meta. */
const page = (csp = "frame-ancestors 'none'", meta?: string, extra: Record<string, string> = {}): Reply => ({
  status: 200,
  headers: { 'content-type': 'text/html', ...SECURITY, 'content-security-policy': csp, ...extra },
  html: `<!doctype html><head><meta charset="UTF-8" />${meta ? metaTag(meta) : ''}<script src="/assets/a.js"></script></head>`,
});
/** Both pages the check reads (front page and a deep link) of a site, answering `reply`. */
const pages = (site: string, reply: Reply) => ({ [`${site}/`]: reply, [`${site}/smoke/deep-link`]: reply });
const green = (): Record<string, Reply | Reply[]> => ({
  [`${portal}/api/health`]: healthy({ platform: true }),
  'https://hello.test.example/api/health': healthy({ app: 'hello' }),
  'https://pantry.test.example/api/health': healthy({ app: 'pantry' }),
  [`${portal}/api/public/catalog`]: { status: 200, body: { apps: [{ slug: 'hello' }, { slug: 'pantry' }, { slug: 'old' }] } },
  'https://hello.test.example/api/auth/login': { status: 302, location: `${portal}/authorize?app=hello&state=s` },
  [`${portal}/authorize?*`]: { status: 302, location: `${portal}/#/signin?next=%2Fauthorize%3Fapp%3Dhello` },
  ...pages(portal, page(CSP.portal)),
  ...pages('https://hello.test.example', page(CSP.header, CSP.meta)),
  ...pages('https://pantry.test.example', page(CSP.header, CSP.meta)),
});
const run = (routes: Record<string, Reply | Reply[]>, opts = {}) => {
  const s = stub(routes);
  return runChecks(plan(targetsFromOutputs(outputs), opts), { fetch: s.fetch, sleep: async () => {}, ...opts }).then((results: any[]) => ({ results, calls: s.calls }));
};

describe('smoke check (#100)', () => {
  it('reads the portal and every app from the CDK outputs', () => {
    expect(targetsFromOutputs(outputs)).toEqual({
      portal,
      portalCsp: CSP.portal,
      apps: [
        { slug: 'hello', url: 'https://hello.test.example', cspMeta: CSP.meta, cspHeader: CSP.header },
        { slug: 'pantry', url: 'https://pantry.test.example', cspMeta: CSP.meta, cspHeader: CSP.header },
      ],
    });
    expect(() => targetsFromOutputs({ 'stacks-test-app-hello': { SiteURL: 'x' } })).toThrow(/PortalURL/);
  });

  it('passes when everything answers', async () => {
    const { results } = await run(green());
    expect(results.map((r: any) => [r.name, r.ok])).toEqual([
      ['portal /api/health', true],
      ['hello /api/health', true],
      ['pantry /api/health', true],
      ['portal /api/public/catalog', true],
      ['portal headers', true],
      ['hello headers and CSP', true],
      ['pantry headers and CSP', true],
      ['hello sign-in redirects to the portal', true],
    ]);
  });

  describe('headers and CSP (#203)', () => {
    const csp = { meta: "default-src 'self'; img-src 'self' \"q\"", header: "default-src 'self'; img-src 'self' \"q\"; frame-ancestors 'none'", portal: "default-src 'self'; frame-ancestors 'none'" };
    const withCsp = {
      'stacks-test-platform': { PortalURL: `${portal}/`, PortalCsp: csp.portal },
      'stacks-test-app-hello': { SiteURL: 'https://hello.test.example', CspMeta: csp.meta, CspHeader: csp.header },
    };
    const runWith = (routes: Record<string, Reply | Reply[]>) => {
      const s = stub(routes);
      return runChecks(plan(targetsFromOutputs(withCsp)), { fetch: s.fetch, sleep: async () => {} }).then((results: any[]) => ({ results, calls: s.calls }));
    };
    const greenCsp = (): Record<string, Reply | Reply[]> => ({
      ...green(),
      ...pages(portal, page(csp.portal)),
      ...pages('https://hello.test.example', page(csp.header, csp.meta)),
    });
    const result = (results: any[], name: string) => results.find((r) => r.name === name);

    it('reads the expected CSPs from the outputs', () => {
      expect(targetsFromOutputs(withCsp)).toEqual({ portal, portalCsp: csp.portal, apps: [{ slug: 'hello', url: 'https://hello.test.example', cspMeta: csp.meta, cspHeader: csp.header }] });
      // An app-only deploy (--portal): the platform's outputs aren't there, so no portal CSP to expect.
      expect(targetsFromOutputs({ 'stacks-test-app-hello': withCsp['stacks-test-app-hello'] }, { portal })).not.toHaveProperty('portalCsp');
    });

    it('passes pages with the expected headers and meta, front page and deep link', async () => {
      const { results, calls } = await runWith(greenCsp());
      expect(results.every((r: any) => r.ok)).toBe(true);
      expect(result(results, 'hello headers and CSP').warnings).toEqual([]);
      expect(calls).toEqual(expect.arrayContaining([`${portal}/`, `${portal}/smoke/deep-link`, 'https://hello.test.example/', 'https://hello.test.example/smoke/deep-link']));
    });

    it('accepts either CSP header the stack says: its own policy, or the shared baseline after the move', async () => {
      const baseline = "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'";
      const outputs = { ...withCsp, 'stacks-test-app-hello': { ...withCsp['stacks-test-app-hello'], CspHeader: baseline } };
      const s = stub({ ...greenCsp(), ...pages('https://hello.test.example', page(baseline, csp.meta)) });
      const results = await runChecks(plan(targetsFromOutputs(outputs)), { fetch: s.fetch, sleep: async () => {} });
      expect(results.every((r: any) => r.ok)).toBe(true);
    });

    const failures: [string, string, Reply, RegExp][] = [
      ['a missing security header', 'https://hello.test.example', page(csp.header, csp.meta, { 'x-frame-options': '' }), /x-frame-options is "", expected "DENY"/],
      ['a short HSTS', 'https://hello.test.example', page(csp.header, csp.meta, { 'strict-transport-security': 'max-age=300' }), /strict-transport-security/],
      ['another CSP header', 'https://hello.test.example', page("default-src *", csp.meta), /content-security-policy is "default-src \*"/],
      ['no CSP meta', 'https://hello.test.example', page(csp.header), /no Content-Security-Policy <meta>/],
      ['another CSP meta', 'https://hello.test.example', page(csp.header, "default-src *"), /the CSP <meta> is "default-src \*"/],
      ['a page that isn\'t HTML', 'https://hello.test.example', page(csp.header, csp.meta, { 'content-type': 'application/xml' }), /expected text\/html/],
      ['the portal\'s CSP', portal, page("default-src *"), /content-security-policy/],
    ];
    for (const [what, site, reply, error] of failures) {
      it(`fails ${what}`, async () => {
        const { results } = await runWith({ ...greenCsp(), ...pages(site, reply) });
        const failed = results.filter((r: any) => !r.ok);
        expect(failed).toHaveLength(1);
        expect(failed[0].error).toMatch(error);
      });
    }

    it('retries header checks for about two minutes (edges pick up a policy change late)', async () => {
      const stale = page("default-src 'self'; frame-ancestors 'none'", csp.meta);
      const fresh = page(csp.header, csp.meta);
      const { results } = await runWith({ ...greenCsp(), 'https://hello.test.example/': [stale, stale, stale, stale, stale, fresh] });
      expect(result(results, 'hello headers and CSP')).toMatchObject({ ok: true, attempts: 6 });
      const { results: never } = await runWith({ ...greenCsp(), 'https://hello.test.example/': stale });
      expect(result(never, 'hello headers and CSP')).toMatchObject({ ok: false, attempts: 12 });
    });

    it('fails a deep link that differs from the front page, and a meta after a script', async () => {
      const late = { ...(page(csp.header) as object), html: `<head><meta charset="UTF-8" /><script src="/a.js"></script>${metaTag(csp.meta)}</head>` } as Reply;
      const { results } = await runWith({ ...greenCsp(), 'https://hello.test.example/smoke/deep-link': late });
      expect(result(results, 'hello headers and CSP').error).toMatch(/smoke\/deep-link: an element that can load something comes before the CSP <meta>/);
    });

    it('without the outputs (older stacks), warns that neither the meta nor the headers were checked', async () => {
      const bare = { 'stacks-test-platform': { PortalURL: portal }, 'stacks-test-app-hello': { SiteURL: 'https://hello.test.example' } };
      const s = stub(green());
      const results = await runChecks(plan(targetsFromOutputs(bare)), { fetch: s.fetch, sleep: async () => {} });
      expect(result(results, 'hello headers and CSP')).toMatchObject({ ok: true, warnings: [expect.stringMatching(/no CspMeta/), expect.stringMatching(/no CspHeader/)] });
      expect(result(results, 'portal headers')).toMatchObject({ ok: true, warnings: [] });
    });

    it('an app with no headers policy yet (CspMeta, no CspHeader): checks the meta only, and warns', async () => {
      const step1 = { ...withCsp, 'stacks-test-app-hello': { SiteURL: 'https://hello.test.example', CspMeta: csp.meta } };
      const bareHeaders: Reply = { status: 200, headers: { 'content-type': 'text/html' }, html: `<head><meta charset="UTF-8" />${metaTag(csp.meta)}<script src="/a.js"></script></head>` };
      const ok = stub({ ...greenCsp(), ...pages('https://hello.test.example', bareHeaders) });
      const results = await runChecks(plan(targetsFromOutputs(step1)), { fetch: ok.fetch, sleep: async () => {} });
      expect(result(results, 'hello headers and CSP')).toMatchObject({ ok: true, warnings: [expect.stringMatching(/no CspHeader/)] });
      const wrong = stub({ ...greenCsp(), ...pages('https://hello.test.example', { ...(bareHeaders as object), html: '<head><meta charset="UTF-8" /></head>' } as Reply) });
      const failed = await runChecks(plan(targetsFromOutputs(step1)), { fetch: wrong.fetch, sleep: async () => {} });
      expect(result(failed, 'hello headers and CSP').error).toMatch(/no Content-Security-Policy <meta>/);
    });

    it('reads a meta\'s content, escaped quotes and all', () => {
      expect(cspMetaOf(`<meta charset="x">${metaTag('a "b" & c')}<script>`)).toEqual({ content: 'a "b" & c', late: false });
      expect(cspMetaOf('<meta charset="x">')).toBeUndefined();
      expect(cspMetaOf(`<html><head><title>t</title><meta charset="x">${metaTag('a')}`)!.late).toBe(false);
      expect(cspMetaOf(`<meta charset="x"><!-- <script src="/old.js"></script> -->${metaTag('a')}`)!.late).toBe(false);
      for (const early of ['<base href="/">', '<img src="x">', '<iframe src="x">']) expect(cspMetaOf(`<meta charset="x">${early}${metaTag('a')}`)!.late, early).toBe(true);
    });
  });

  it('fails an app answering 500, after retrying', async () => {
    const { results, calls } = await run({ ...green(), 'https://pantry.test.example/api/health': { status: 500, body: {} } });
    const pantry = results.find((r: any) => r.name === 'pantry /api/health');
    expect(pantry).toMatchObject({ ok: false, attempts: 4, error: expect.stringContaining('500, expected 200') });
    expect(calls.filter((c) => c === 'https://pantry.test.example/api/health').length).toBe(4);
  });

  it('recovers when a check fails once (warm-up)', async () => {
    const { results } = await run({ ...green(), [`${portal}/api/health`]: [new Error('ECONNRESET'), healthy()] });
    expect(results[0]).toMatchObject({ ok: true, attempts: 2 });
  });

  it('fails when sign-in redirects somewhere else', async () => {
    const { results } = await run({ ...green(), 'https://hello.test.example/api/auth/login': { status: 302, location: 'https://evil.example/authorize?x' } });
    expect(results.at(-1)).toMatchObject({ ok: false, error: expect.stringContaining('expected 302 to https://auth.test.example/authorize?') });
    const { results: r2 } = await run({ ...green(), [`${portal}/authorize?*`]: { status: 500 } });
    expect(r2.at(-1)).toMatchObject({ ok: false, error: expect.stringContaining('/#/signin?next=') });
  });

  it('fails a catalog listing none of the deployed apps, but allows archived ones to be missing', async () => {
    const { results } = await run({ ...green(), [`${portal}/api/public/catalog`]: { status: 200, body: { apps: [] } } });
    expect(results[3]).toMatchObject({ ok: false, error: expect.stringContaining('lists none of the deployed apps (hello, pantry)') });
    const { results: some } = await run({ ...green(), [`${portal}/api/public/catalog`]: { status: 200, body: { apps: [{ slug: 'hello' }] } } });
    expect(some[3]).toMatchObject({ ok: true });
  });

  it('probes sign-in on the reference app even when another sorts first', async () => {
    const withAardvark = { ...outputs, 'stacks-test-app-aardvark': { SiteURL: 'https://aardvark.test.example' } };
    const checks = plan(targetsFromOutputs(withAardvark));
    expect(checks.at(-1).name).toBe('hello sign-in redirects to the portal');
    const noHello = plan(targetsFromOutputs({ 'stacks-test-platform': { PortalURL: portal }, 'stacks-test-app-pantry': { SiteURL: 'https://pantry.test.example' } }));
    expect(noHello.at(-1).name).toBe('pantry sign-in redirects to the portal');
  });

  describe('after an app-only deploy (--portal)', () => {
    const appOnly = { 'stacks-test-app-pantry': { SiteURL: 'https://pantry.test.example', CspMeta: CSP.meta, CspHeader: CSP.header } };
    const runAppOnly = (routes: Record<string, Reply | Reply[]>) => {
      const s = stub(routes);
      return runChecks(plan(targetsFromOutputs(appOnly, { portal: `${portal}/` }), { appsOnly: true }), { fetch: s.fetch, sleep: async () => {}, delayMs: 0 });
    };

    it('checks the given portal, the one app and its sign-in', async () => {
      expect(targetsFromOutputs(appOnly, { portal: `${portal}/` })).toEqual({ portal, apps: [{ slug: 'pantry', url: 'https://pantry.test.example', cspMeta: CSP.meta, cspHeader: CSP.header }] });
      const results = await runAppOnly({
        ...green(),
        'https://pantry.test.example/api/auth/login': { status: 302, location: `${portal}/authorize?app=pantry&state=s` },
      });
      expect(results.map((r: any) => [r.name, r.ok])).toEqual([
        ['portal /api/health', true],
        ['pantry /api/health', true],
        ['portal /api/public/catalog', true],
        ['portal headers', true],
        ['pantry headers and CSP', true],
        ['pantry sign-in redirects to the portal', true],
      ]);
    });

    it('fails a catalog without the one app (archived and broken look the same), or an empty one', async () => {
      const login = { 'https://pantry.test.example/api/auth/login': { status: 302, location: `${portal}/authorize?app=pantry&state=s` } };
      const without = await runAppOnly({ ...green(), ...login, [`${portal}/api/public/catalog`]: { status: 200, body: { apps: [{ slug: 'hello' }] } } });
      expect(without[2]).toMatchObject({ ok: false, error: expect.stringContaining("doesn't list pantry") });
      const empty = await runAppOnly({ ...green(), ...login, [`${portal}/api/public/catalog`]: { status: 200, body: { apps: [{}, null] } } });
      expect(empty[2]).toMatchObject({ ok: false });
    });

    it('doesn\'t warn that the portal is on another commit (it wasn\'t deployed), but still checks the app', async () => {
      const sha = 'a'.repeat(40);
      const s = stub({
        ...green(),
        [`${portal}/api/health`]: healthy({ build: 'b'.repeat(40) }),
        'https://pantry.test.example/api/health': healthy({ build: 'c'.repeat(40) }),
        'https://pantry.test.example/api/auth/login': { status: 302, location: `${portal}/authorize?app=pantry&state=s` },
      });
      const results = await runChecks(plan(targetsFromOutputs(appOnly, { portal }), { appsOnly: true, sha }), { fetch: s.fetch, sleep: async () => {}, delayMs: 0 });
      expect(results[0]).toMatchObject({ ok: true, warnings: [] });
      expect(results[1].warnings[0]).toMatch(/mixed versions/);
    });

    it('fails the one app\'s refused sign-in', async () => {
      const refused = { 'https://pantry.test.example/api/auth/login': { status: 302, location: `${portal}/authorize?app=pantry&state=s` }, [`${portal}/authorize?*`]: { status: 404 } };
      const r = await runAppOnly({ ...green(), ...refused });
      expect(r.at(-1)).toMatchObject({ name: 'pantry sign-in redirects to the portal', ok: false });
    });

    it('needs exactly one app in the outputs', () => {
      expect(() => plan(targetsFromOutputs({}, { portal }), { appsOnly: true })).toThrow(/one app in its outputs, found 0/);
    });

    it('still needs a portal: no PortalURL and no --portal fails', () => {
      expect(() => targetsFromOutputs(appOnly)).toThrow(/--portal/);
    });
  });

  it('escapes workflow command messages', () => {
    expect(escapeCommand('next=%2Fa\nline')).toBe('next=%252Fa%0Aline');
  });

  it('only warns about missing secrets', async () => {
    const { results } = await run({ ...green(), 'https://hello.test.example/api/health': healthy({ missingSecrets: ['API_KEY'], missingPlatformKeys: ['CLOUDFLARE_TURN_KEY_ID'] }) });
    expect(results[1]).toMatchObject({ ok: true, warnings: ['missing secrets: API_KEY', 'missing platform keys: CLOUDFLARE_TURN_KEY_ID'] });
    expect(summary('staging', results)).toContain('⚠️ | hello /api/health | missing secrets: API_KEY');
  });

  it('runs only health checks in maintenance', async () => {
    const { results, calls } = await run(green(), { maintenance: true });
    expect(results).toHaveLength(3);
    expect(calls.some((c) => c.includes('catalog') || c.includes('login'))).toBe(false);
  });

  it('fails a health body without ok: true, and a catalog without apps', async () => {
    const { results } = await run({ ...green(), [`${portal}/api/health`]: { status: 200, body: { ok: false } }, [`${portal}/api/public/catalog`]: { status: 200, body: {} } });
    expect(results[0]).toMatchObject({ ok: false, error: expect.stringContaining('"ok": true') });
    expect(results[3]).toMatchObject({ ok: false, error: expect.stringContaining('"apps"') });
    expect(summary('production', results)).toMatch(/^### Smoke check \(production\): 2 failed/);
  });

  describe('which commit each stack runs (#105)', () => {
    const sha = 'a'.repeat(40);
    const other = 'b'.repeat(40);
    const withBuild = (build?: string) => ({
      ...green(),
      [`${portal}/api/health`]: healthy({ platform: true, build: sha }),
      'https://hello.test.example/api/health': healthy({ app: 'hello', build: sha }),
      'https://pantry.test.example/api/health': healthy({ app: 'pantry', ...(build ? { build } : {}) }),
    });
    const runSha = async (routes: Record<string, Reply | Reply[]>, opts: { sha?: string } = {}) => {
      const { fetch } = stub(routes);
      return runChecks(plan(targetsFromOutputs(outputs), opts), { fetch, sleep: async () => {}, delayMs: 0 });
    };

    it('shows each stack\'s build in the table', async () => {
      const results = await runSha(withBuild(sha), { sha });
      expect(results.every((r: any) => r.ok && !r.warnings.length)).toBe(true);
      expect(summary('staging', results)).toContain('| ✅ | hello /api/health | build aaaaaaa |');
    });

    it('warns, and still passes, when a stack runs another commit', async () => {
      const results = await runSha(withBuild(other), { sha });
      const pantry = results.find((r: any) => r.name === 'pantry /api/health');
      expect(pantry.ok).toBe(true);
      expect(pantry.warnings).toEqual(['runs bbbbbbb, not aaaaaaa: mixed versions (docs/ROLLBACK.md)']);
    });

    it('warns "unknown" for a stack that doesn\'t say (deployed before #105)', async () => {
      const results = await runSha(withBuild(undefined), { sha });
      expect(results.find((r: any) => r.name === 'pantry /api/health').warnings).toEqual(['build unknown (no "build" in /api/health), expected aaaaaaa']);
    });

    it('says nothing about builds without --sha', async () => {
      const results = await runSha(withBuild(other));
      expect(results.every((r: any) => !r.warnings.length)).toBe(true);
    });
  });
});
