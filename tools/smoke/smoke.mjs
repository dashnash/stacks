#!/usr/bin/env node
/**
 * Smoke check after a deploy (#100): is every API up, does the catalog answer, does sign-in start?
 *
 *   node tools/smoke/smoke.mjs <outputs.json> --env staging|production [--sha <commit>] [--portal <url>]
 *
 * `outputs.json` is `cdk deploy --outputs-file`: the platform stack's `PortalURL` and each app
 * stack's `SiteURL` (held apps aren't deployed, so they aren't checked). Fails on network errors,
 * 5xx, a wrong status or a wrong redirect. Missing secrets in a health body are warnings. While the
 * environment is in maintenance (stacks.config.json) only the health checks run.
 *
 * `--portal <url>`: the run deployed only apps (deploy.yml's one-app mode), so the outputs have no
 * `PortalURL`: check the portal at this URL instead (no mixed-versions warning for it: it wasn't
 * deployed), and that the catalog lists the one app.
 *
 * Headers (#203): every app's and the portal's front page and a deep link must send the security
 * headers, the CSP header the stack outputs (`CspHeader`, `PortalCsp`), and (apps) the CSP `<meta>`
 * it outputs (`CspMeta`), ahead of every script and stylesheet. An app that outputs no `CspHeader` has
 * no headers policy (between the two steps of #203): only its meta is checked, with a warning.
 *
 * Every `/api/health` names the commit it runs (`build`, #105); the table shows it. With `--sha`
 * (the commit just deployed) a stack on another commit, or one that doesn't say, is a warning, never
 * a failure: after a partly failed `cdk deploy --all` that is how mixed versions show (docs/ROLLBACK.md).
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * `{ portal, portalCsp?, apps: [{ slug, url, cspMeta?, cspHeader? }] }` from a CDK outputs file's
 * parsed JSON (`portal`: the URL when the platform wasn't deployed; then there's no `portalCsp`).
 */
export function targetsFromOutputs(outputs, { portal: given } = {}) {
  let portal = given ? trim(given) : undefined;
  let portalCsp;
  const apps = [];
  for (const [stack, values] of Object.entries(outputs ?? {})) {
    if (values?.PortalURL && !given) {
      portal = trim(values.PortalURL);
      if (values.PortalCsp) portalCsp = values.PortalCsp;
    }
    const app = /-app-(.+)$/.exec(stack)?.[1];
    if (app && values?.SiteURL) {
      apps.push({ slug: app, url: trim(values.SiteURL), ...(values.CspMeta ? { cspMeta: values.CspMeta } : {}), ...(values.CspHeader ? { cspHeader: values.CspHeader } : {}) });
    }
  }
  if (!portal) throw new Error('No PortalURL in the outputs file (did the platform stack deploy? For an app-only deploy pass --portal)');
  apps.sort((a, b) => a.slug.localeCompare(b.slug));
  return { portal, ...(portalCsp ? { portalCsp } : {}), apps };
}
const trim = (url) => String(url).replace(/\/+$/, '');

/** The app whose sign-in is probed: the reference app when deployed (stable), else the first. */
export const SIGN_IN_PROBE = 'hello';
export const probeApp = (apps) => apps.find((a) => a.slug === SIGN_IN_PROBE) ?? apps[0];

/** The checks to run, in order. Each `run(fetch)` resolves to `{ warnings? }` or throws with the reason. */
export function plan({ portal, portalCsp, apps }, { maintenance = false, sha, appsOnly = false } = {}) {
  // An app-only deploy deployed exactly one app: anything else means the outputs aren't what ran.
  if (appsOnly && apps.length !== 1) throw new Error(`An app-only deploy should have one app in its outputs, found ${apps.length}`);
  const checks = [
    // After an app-only deploy the portal is on an older commit by design: no mixed-versions warning.
    { name: 'portal /api/health', run: (f) => health(f, `${portal}/api/health`, appsOnly ? undefined : sha) },
    ...apps.map((a) => ({ name: `${a.slug} /api/health`, run: (f) => health(f, `${a.url}/api/health`, sha) })),
  ];
  if (maintenance) return checks;
  checks.push({ name: 'portal /api/public/catalog', run: (f) => catalog(f, `${portal}/api/public/catalog`, apps.map((a) => a.slug), appsOnly) });
  // A response headers policy change can take minutes to reach every CloudFront edge after
  // CloudFormation is done, so header checks retry for about two minutes, not 30 seconds.
  checks.push({ name: 'portal headers', attempts: HEADER_ATTEMPTS, run: (f) => headers(f, portal, { cspHeader: portalCsp }) });
  for (const a of apps) checks.push({ name: `${a.slug} headers and CSP`, attempts: HEADER_ATTEMPTS, run: (f) => headers(f, a.url, { cspHeader: a.cspHeader, cspMeta: a.cspMeta, app: true }) });
  const probe = probeApp(apps);
  if (probe) checks.push({ name: `${probe.slug} sign-in redirects to the portal`, run: (f) => signIn(f, probe.url, portal) });
  return checks;
}

/** Tries for a header check (10 s apart). */
export const HEADER_ATTEMPTS = 12;

/** The security headers every site sends (CloudFront response headers policies, #203): exact values, or a pattern. */
export const SECURITY_HEADERS = {
  'strict-transport-security': /^max-age=31536000(;|$)/,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

const unescapeAttr = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Elements that may come before the CSP meta: they load nothing (as in @stacks/infra's injectCspMeta). */
export const BEFORE_CSP_META = new Set(['html', 'head', 'title', 'meta']);

/** The page's CSP `<meta>` content, and whether any element that can load something comes before it. */
export function cspMetaOf(page) {
  // Comments blanked out (same length), so a commented-out tag counts for nothing.
  const html = page.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
  const m = /<meta\s+http-equiv=["']?content-security-policy["']?\s+content="([^"]*)"\s*\/?>/i.exec(html);
  if (!m) return undefined;
  const late = [...html.slice(0, m.index).matchAll(/<([a-z][\w-]*)/gi)].some((t) => !BEFORE_CSP_META.has(t[1].toLowerCase()));
  return { content: unescapeAttr(m[1]), late };
}

/**
 * The front page and a deep link (the SPA rewrite) are HTML with the security headers, the expected
 * CSP header (when the outputs say; else at least `frame-ancestors 'none'`), and for an app the
 * expected CSP `<meta>` ahead of every script and stylesheet (a missing `CspMeta` output is a warning).
 */
async function headers(f, site, { cspHeader, cspMeta, app = false }) {
  const warnings = [];
  if (app && !cspMeta) warnings.push('no CspMeta in the outputs: the page\'s CSP <meta> was not checked');
  // An app stack that outputs no CspHeader has no headers policy yet (#203, between its two steps).
  const checkHeaders = !app || !!cspHeader;
  if (!checkHeaders) warnings.push('no CspHeader in the outputs: security headers not checked (no headers policy yet, #203)');
  for (const url of [`${site}/`, `${site}/smoke/deep-link`]) {
    const res = await f(url, { redirect: 'manual' });
    if (res.status !== 200) throw new Error(`${url}: ${res.status}, expected 200`);
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('text/html')) throw new Error(`${url}: content-type "${type}", expected text/html`);
    for (const [name, value] of checkHeaders ? Object.entries(SECURITY_HEADERS) : []) {
      const got = res.headers.get(name);
      if (typeof value === 'string' ? got !== value : !value.test(got ?? '')) throw new Error(`${url}: ${name} is "${got ?? ''}", expected ${typeof value === 'string' ? `"${value}"` : value}`);
    }
    const csp = res.headers.get('content-security-policy') ?? '';
    if (checkHeaders && (cspHeader ? csp !== cspHeader : !csp.includes("frame-ancestors 'none'"))) {
      throw new Error(`${url}: content-security-policy is "${csp}", expected ${cspHeader ? `"${cspHeader}"` : "one with frame-ancestors 'none'"}`);
    }
    if (app && cspMeta) {
      const meta = cspMetaOf(await res.text());
      if (!meta) throw new Error(`${url}: no Content-Security-Policy <meta>`);
      if (meta.content !== cspMeta) throw new Error(`${url}: the CSP <meta> is "${meta.content}", expected "${cspMeta}"`);
      if (meta.late) throw new Error(`${url}: an element that can load something comes before the CSP <meta>`);
    } else {
      // Not read: release the connection now rather than at garbage collection.
      await res.body?.cancel?.();
    }
  }
  return { warnings };
}

async function json(res, url) {
  try {
    return await res.json();
  } catch {
    throw new Error(`${url}: not JSON (${res.status})`);
  }
}

/** The short form of a commit for the table (`dev` and other non-hex values stay as they are). */
export const shortSha = (sha) => (/^[0-9a-f]{40}$/.test(String(sha)) ? String(sha).slice(0, 7) : String(sha));

async function health(f, url, sha) {
  const res = await f(url, { redirect: 'manual' });
  if (res.status !== 200) throw new Error(`${url}: ${res.status}, expected 200`);
  const body = await json(res, url);
  if (body?.ok !== true) throw new Error(`${url}: body has no "ok": true`);
  const warnings = [];
  if (body.missingSecrets?.length) warnings.push(`missing secrets: ${body.missingSecrets.join(', ')}`);
  if (body.missingPlatformKeys?.length) warnings.push(`missing platform keys: ${body.missingPlatformKeys.join(', ')}`);
  const build = typeof body.build === 'string' ? body.build : undefined;
  if (sha && !build) warnings.push(`build unknown (no "build" in /api/health), expected ${shortSha(sha)}`);
  else if (sha && build !== sha) warnings.push(`runs ${shortSha(build)}, not ${shortSha(sha)}: mixed versions (docs/ROLLBACK.md)`);
  return { warnings, build };
}

/**
 * The catalog must list at least one of the apps just deployed: an empty list means the registry
 * read broke. (Not all of them: an archived app stays deployed but leaves the catalog.) After an
 * app-only deploy (`onlyApp`) it must list that app: archived and a broken registration look the
 * same from outside, so a missing one fails, and the message says what to do if it's archived.
 */
async function catalog(f, url, slugs, onlyApp = false) {
  const res = await f(url, { redirect: 'manual' });
  if (res.status !== 200) throw new Error(`${url}: ${res.status}, expected 200`);
  const body = await json(res, url);
  if (!Array.isArray(body?.apps)) throw new Error(`${url}: no "apps" list`);
  const listed = new Set(body.apps.map((a) => a?.slug).filter((s) => typeof s === 'string' && s));
  if (onlyApp) {
    const missing = slugs.filter((s) => !listed.has(s));
    if (missing.length) throw new Error(`${url}: doesn't list ${missing.join(', ')}: its registration broke, or it's archived (then run Deploy by hand on main: a full deploy's smoke check doesn't need it)`);
  } else if (slugs.length && !slugs.some((s) => listed.has(s))) throw new Error(`${url}: lists none of the deployed apps (${slugs.join(', ')})`);
  return { warnings: [] };
}

/** App login → the platform's /authorize → (signed out) the portal's sign-in page. */
async function signIn(f, appUrl, portal) {
  const start = `${appUrl}/api/auth/login`;
  const first = await f(start, { redirect: 'manual' });
  const authorize = first.headers.get('location') ?? '';
  if (first.status !== 302 || !authorize.startsWith(`${portal}/authorize?`)) {
    throw new Error(`${start}: ${first.status} to "${authorize}", expected 302 to ${portal}/authorize?…`);
  }
  const second = await f(authorize, { redirect: 'manual' });
  const signin = second.headers.get('location') ?? '';
  if (second.status !== 302 || !signin.startsWith(`${portal}/#/signin?next=`)) {
    throw new Error(`${portal}/authorize: ${second.status} to "${signin}", expected 302 to ${portal}/#/signin?next=…`);
  }
  return { warnings: [] };
}

/** Runs every check with retries; never throws. Returns one result per check. */
export async function runChecks(checks, { fetch: f = globalThis.fetch, attempts = 4, delayMs = 10_000, timeoutMs = 10_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const timed = (url, init) => f(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const results = [];
  for (const check of checks) {
    let error;
    const tries = check.attempts ?? attempts;
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        const { warnings = [], build } = (await check.run(timed)) ?? {};
        results.push({ name: check.name, ok: true, attempts: attempt, warnings, ...(build ? { build } : {}) });
        error = undefined;
        break;
      } catch (err) {
        error = err;
        if (attempt < tries) await sleep(delayMs);
      }
    }
    if (error) results.push({ name: check.name, ok: false, attempts: tries, warnings: [], error: error.message ?? String(error) });
  }
  return results;
}

/** Escapes a GitHub workflow command message (`%`, CR, LF). */
export const escapeCommand = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** A Markdown table for the job summary. */
export function summary(env, results) {
  const failed = results.filter((r) => !r.ok).length;
  const notes = (r) => [...r.warnings, ...(r.build ? [`build ${shortSha(r.build)}`] : []), ...(r.attempts > 1 ? [`ok after ${r.attempts} tries`] : [])].join('; ');
  const rows = results.map((r) => `| ${r.ok ? (r.warnings.length ? '⚠️' : '✅') : '❌'} | ${r.name} | ${r.ok ? notes(r) : r.error} |`);
  return [`### Smoke check (${env}): ${failed ? `${failed} failed` : 'all passed'}`, '', '| | Check | Notes |', '| --- | --- | --- |', ...rows, ''].join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const env = args[args.indexOf('--env') + 1];
  if (!file || !['staging', 'production'].includes(env)) {
    console.error('Usage: smoke.mjs <outputs.json> --env staging|production [--sha <commit>] [--portal <url>]');
    process.exit(2);
  }
  const config = JSON.parse(readFileSync(new URL('../../stacks.config.json', import.meta.url), 'utf8'));
  const maintenance = config.environments?.[env]?.maintenance === true;
  const portal = args.includes('--portal') ? args[args.indexOf('--portal') + 1] : undefined;
  const targets = targetsFromOutputs(JSON.parse(readFileSync(file, 'utf8')), { portal });
  const sha = args.includes('--sha') ? args[args.indexOf('--sha') + 1] : undefined;
  const results = await runChecks(plan(targets, { maintenance, sha, appsOnly: !!portal }));
  for (const r of results) {
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.build ? ` (build ${shortSha(r.build)})` : ''}${r.ok ? r.warnings.map((w) => `\n     warning: ${w}`).join('') : `\n     ${r.error}`}`);
    for (const w of r.warnings) console.log(`::warning title=Smoke ${escapeCommand(r.name)}::${escapeCommand(w)}`);
    if (!r.ok) console.log(`::error title=Smoke check failed (${env})::${escapeCommand(`${r.name}: ${r.error}`)}`);
  }
  if (maintenance) console.log(`${env} is in maintenance: only health checks ran.`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(env, results));
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
