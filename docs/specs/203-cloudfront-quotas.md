# #203 CloudFront per-account quotas: one headers policy per environment, and a CI guard

The production deploy of `stacks-prod-app-conductor` failed in
[Deploy run 47533006150](https://github.com/dashnash/stacks/actions/runs/47533006150):
`SiteHeaders` (`AWS::CloudFront::ResponseHeadersPolicy`) hit "Account's Response Headers Policies limit
reached". Staging and production share one AWS account, and every `AppStack` creates its own
response headers policy (`packages/infra/src/app-stack.ts`, `SiteHeaders`) because each app's
Content-Security-Policy differs (`buildCsp`). So the account holds (apps + 1 portal) × 2 environments
policies against a default quota of 20. The next new app fails the same way.

After this change the number of response headers policies no longer grows with apps (4 in the account,
for good), every app and the portal send the same effective headers as today, the staging smoke check
proves it for every app, and a test in `npm test` goes red before a PR can cross any per-account
CloudFront quota.

**Status: approved by the owner, 2026-12-05.** One change during implementation, from the agent reviews of #206: the shared header's baseline CSP also has the environment's `script-src` (enforced by the browser, rather than synth checks trying to spot scriptable files), so manifests can't add `scriptSrc`. The owner confirmed Stacks is the only creator of CloudFront
resources in the account, so every `outsideStacks` is 0.

## Vendor facts (cited)

AWS [CloudFront quotas](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html),
read 2026-12-05:

| Quota (per AWS account) | Default | Adjustable | Section |
| --- | --- | --- | --- |
| Custom response headers policies | 20 | yes | [#limits-policies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html#limits-policies) |
| Custom cache policies | 20 | yes | #limits-policies |
| Custom origin request policies | 20 | yes | #limits-policies |
| CloudFront Functions | 100 | **unverified** (the row has no "request a higher quota" link; the page marks only size and network-call quotas as not adjustable) | [#limits-functions](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html#limits-functions) |
| Origin access controls | 100 | yes | [#limits-web-distributions](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html#limits-web-distributions) |
| Distributions | **500** (PLATFORM_SPEC says 200: out of date) | yes | #limits-web-distributions |

Also on that page: "Maximum length of the Content-Security-Policy header value | 1,783 characters"
(adjustable, [#limits-custom-headers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html#limits-custom-headers));
a CloudFront Function is at most 10 KB, "This quota isn't adjustable"; "Distributions associated with
the same function | 100". The [response headers policy guide](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/understanding-response-headers-policies.html#understanding-response-headers-policies-security)
repeats "The `Content-Security-Policy` header value is limited to 1783 characters."

CSP delivered in a `<meta>` element, [CSP Level 3 §3.3](https://www.w3.org/TR/CSP3/#meta-element)
(verbatim): "The `Content-Security-Policy-Report-Only` header is not supported inside a meta element.
Neither are the `report-uri`, `frame-ancestors`, and `sandbox` directives. Authors are strongly
encouraged to place meta elements as early in the document as possible, because policies in meta
elements are not applied to content which precedes them."

Several policies on one document: [MDN, Multiple content security policies](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Content-Security-Policy#multiple_content_security_policies):
"The CSP mechanism allows multiple policies being specified for a resource, including via the
`Content-Security-Policy` header, the `Content-Security-Policy-Report-Only` header and a `<meta>`
element." and "Adding additional policies *can only further restrict* the capabilities of the
protected resource". So a header policy and a meta policy both apply, and a fetch must pass both.

Unverified: whether one CloudFront Function may be associated with both the viewer-request and the
viewer-response event of the same cache behavior (option b′ below). S3 object metadata cannot set a
`Content-Security-Policy` header ([S3 metadata](https://docs.aws.amazon.com/AmazonS3/latest/userguide/UsingMetadata.html):
user metadata must start with `x-amz-meta-`), so the origin can't carry it either.

## Today's count (from the templates, not from AWS)

Nine apps, no `holdApps`, one `legacyRedirects` root per environment:

| Resource | Per environment | Both environments | Default quota |
| --- | --- | --- | --- |
| Response headers policies | apps + 1 (portal) = 10 | 20 | 20 |
| CloudFront Functions | apps + 1 (portal router) + 1 (legacy redirect) = 11 | 22 | 100 |
| Origin access controls | apps + 1 (portal bucket) = 10 | 20 | 100 |
| Distributions | apps + 1 (portal) + 1 (legacy redirect) = 11 | 22 | 500 |
| Cache / origin request policies | 0 (managed policies only) | 0 | 20 / 20 |

The production Conductor policy would have been the 20th of our own, yet the quota was already
reached, so the account held at least one more (a policy from outside these templates, or a transient
one: a replaced policy is created before the old one is deleted). The owner confirmed nothing outside
Stacks creates CloudFront resources, so the likeliest source is a Stacks stack no longer in the code (the
`book-club` → `mofobookklub` rename: CDK never deletes the stack of an app that left `apps/`). Unverified;
deleting such a stack is optional and the owner's call. PR 2's Limits note says the guard can't see these.

## Decisions (proposed; settled once the owner approves this PR)

| Topic | Decision |
| --- | --- |
| Where each app's CSP goes | **Option a: a `<meta http-equiv="Content-Security-Policy">` in each HTML file, written at deploy time**, plus a shared header CSP for what a meta can't carry (next row). Comparison below. |
| Shared policy | `PlatformStack` creates one more policy per environment, `AppHeaders`, used by every app distribution: HSTS 365 days (no `includeSubdomains`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` (today's values) and a **baseline CSP header** `script-src 'self' <auth origin>; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`, all `override: true`. Every directive is the value every app already has, so a page's effective policy is unchanged; `script-src` means no response outside a page's meta can run inline script, whatever the file (added during implementation, see Status). No other fetch directive (a `default-src` there would block each app's extra `connect-src`/`img-src` sources, since both policies must pass); manifests can no longer add `scriptSrc` (none does). The portal keeps `PortalHeaders` unchanged (its CSP is its own and fixed). Total: 2 policies per environment, 4 in the account, whatever the number of apps. |
| How apps find it | `PlatformStack` writes the policy ID to SSM `/stacks/<env>/cloudfront/app-headers-policy-id` (a new `ssmNames(env).appHeadersPolicyId`). `AppStack` uses `ResponseHeadersPolicy.fromResponseHeadersPolicyId(this, 'SharedHeaders', ssm.StringParameter.valueForStringParameter(...))`, resolved by CloudFormation at deploy like the certificate ARN today. No CloudFormation export and no stack dependency, so a one-app deploy (`-c app=<slug>`, `deploy-test.yml`) still touches only `stacks-<env>-app-<slug>`, and synth still needs no credentials. |
| Changing the shared policy | Always in place (same logical ID and name). A change reaches every app with the platform deploy, no app redeploy. Never replace it: the old one can't be deleted while distributions use it, and app stacks hold its ID until redeployed. A comment in `platform-stack.ts` says so. |
| Writing the meta | `AppStack` reads every top-level `*.html` in the app's `web/dist` at synth (today `index.html`; Book Club also `privacy.html`, `tos.html`), inserts `<meta http-equiv="Content-Security-Policy" content="…">` directly after `<meta charset>`, and uploads it with `s3deploy.Source.data(name, html)` in `DeployWeb`, those files excluded from the `Source.asset`. `Source.data` resolves deploy-time tokens (the realtime host), as `config.json` already does with `jsonData`. Synth fails if a file has no `<meta charset>` or has a `<script>`, `<link>` or `<style>` before it (the meta wouldn't cover it). The meta's content is `buildCsp(...)` without `frame-ancestors` (ignored in a meta, and it would log a console warning); attribute-escaped. |
| CSP length | The meta has no 1,783-character ceiling, so a long manifest `csp` no longer needs a quota request. |
| CI guard | A test in `packages/infra/tests/cloudfront-quotas.test.ts` (next section). |
| Staging check | The smoke check asserts each app's and the portal's headers and CSP (section below), on staging before production and again on production. |
| CSP reports | None today (no `report-uri`/`report-to` anywhere), so nothing is lost. Reporting meta-policy violations later would go through a `securitypolicyviolation` listener in `@stacks/web`, not `report-uri`: out of scope. |
| Conductor | Nothing needed from the `stacks-198-conductor` session. Its production stack is unblocked by the quota increase (Owner steps), then picks up this change like every app. `apps/` is not touched. |

### The options for each app's CSP

What changes for every existing app (all 9 build their CSP with `buildCsp`; only Book Club adds
manifest sources; none uses `report-uri` or `sandbox`):

| | a. Meta CSP + shared header (recommended) | b. Viewer-response function per app | c. Keep per-app policies, raise the quota |
| --- | --- | --- | --- |
| New per-app CloudFront resources | none (−1 policy per app per env) | +1 function per app per env (−1 policy) | none |
| Account ceiling | policies: fixed at 4; next ceiling functions and OACs, 2 per app, ~48 apps against 100 | functions: 2 per app per env, ~24 apps against 100 (adjustable: unverified) | policies: one owner quota request every few apps |
| Fetch directives (`default-src`, `script-src`, `style-src`, `img-src`, `connect-src`, `font-src`, `frame-src`, `media-src`, `object-src`) | same values, in the meta | same header | same |
| `base-uri`, `form-action` | in both meta and shared header, same values | same header | same |
| `frame-ancestors 'none'` | moves to the shared header (same value); `X-Frame-Options: DENY` also stays | same header | same |
| `report-uri` / `sandbox` | not used today; could only go in the shared header | possible per app | possible per app |
| Non-HTML responses (JS, images, `config.json`, SVG, XML, HTML under `assets/`) | carry only the baseline CSP header, whose `script-src` blocks inline and third-party script in any of them. They aren't limited by the app's `connect-src`: a worker (none today) or such a document could fetch any origin. Accepted: CSP isn't an egress control here (pages can navigate, Lambdas can call out) | same header | same |
| Applies from | the meta's position: it's put before every script, link and style (synth check) | the response | the response |
| Other HTML files (Book Club `privacy.html`, `tos.html`) | get the meta too (every top-level `*.html`) | header | header |
| Moving parts | an HTML rewrite at synth, tested | a function per app; runs on every response | owner AWS step per few apps |

**Recommendation: a.** It removes the per-app resource entirely, costs nothing per request, keeps every
directive's effective value (the shared header carries `frame-ancestors`), and also lifts the CSP length
cap. Its cost is an HTML rewrite at synth, which is pure, unit-tested and checked live by the smoke check.

**b′** (fallback if the owner prefers a real per-app header): reuse each app's existing `SpaRewrite`
function for the viewer-response event too, branching on `event.context.eventType`. Zero new resources,
but unverified that CloudFront accepts one function on both events of a behavior; it would need a
`deploy-test.yml` trial first. **d** (one shared viewer-response function per environment reading each
host's CSP from a CloudFront KeyValueStore) keeps real headers at a fixed count, but a one-app deploy
would have to write its key through a custom resource: rejected as too many moving parts.

## CI guard

`packages/infra/tests/cloudfront-quotas.test.ts`, part of `npm test` (so the `check` job), kept fast
(#197):

- **What it counts:** CloudFormation resources of type `AWS::CloudFront::ResponseHeadersPolicy`,
  `AWS::CloudFront::Function`, `AWS::CloudFront::OriginAccessControl`, `AWS::CloudFront::Distribution`,
  `AWS::CloudFront::CachePolicy` and `AWS::CloudFront::OriginRequestPolicy`.
- **How, cheaply:** it synthesizes, per environment, `PlatformStack`, `LegacyRedirectStack` and one
  `AppStack` (hello, with the existing `fakeEntry` and fixture `web/dist`, as `infra.test.ts` does), and
  multiplies the app's count by that environment's apps (`discoverApps` minus `holdApps`). A second
  assertion synthesizes an AppStack whose manifest enables every module (realtime, gameServer, content,
  …) and requires the same CloudFront counts as hello, so a module that adds a CloudFront resource fails
  loudly and the guard is extended then.
- **Across both environments:** `total = Σ_env (platform + legacy + apps(env) × perApp) + outsideStacks`.
- **Quota table** in `stacks.config.json` (validated by `loadStacksConfig`), the account's real values,
  which the owner updates after a quota increase:

  ```json
  "cloudfrontQuotas": {
    "$comment": "Per-account CloudFront quotas (staging and production share the account). quota: the account's current value (Service Quotas). outsideStacks: resources of that type in the account not made by this repo (#203).",
    "responseHeadersPolicies": { "quota": 50, "outsideStacks": 0 },
    "functions": { "quota": 100, "outsideStacks": 0 },
    "originAccessControls": { "quota": 100, "outsideStacks": 0 },
    "distributions": { "quota": 500, "outsideStacks": 0 },
    "cachePolicies": { "quota": 20, "outsideStacks": 0 },
    "originRequestPolicies": { "quota": 20, "outsideStacks": 0 }
  }
  ```

  (`responseHeadersPolicies.quota` is whatever the owner's increase grants. `outsideStacks` is 0: Stacks is
  the only creator. It stays for stacks left behind by a removed app.)
- **Thresholds:** at ≥ 80% of a quota the test passes and prints a GitHub `::warning::` annotation (and a
  `console.warn` locally). At ≥ 100% it fails, naming the resource, the count, the quota and what to do
  ("raise it in Service Quotas, then update `cloudfrontQuotas`"). 100% fails rather than "over 100%"
  because a CloudFormation replacement creates the new resource before deleting the old one, so a full
  account can't replace anything.
- **The math is a pure exported function** (`quotaReport(counts, quotas) → rows with ok | warn | fail`),
  tested with a small fake quota table: under 80% ok, 80% warn, 100% fail, plus `outsideStacks` counted.
  That is the acceptance's "fails a PR that would cross a quota, with a test".

## Staging header check (smoke check)

- `AppStack` gets a `Csp` output (the meta's content, deploy-time tokens resolved) and `PlatformStack` a
  `PortalCsp` output (`PORTAL_CSP`), so `outputs.json` holds the expected values.
- `tools/smoke/smoke.mjs` adds, per app, `GET <site>/` and `GET <site>/smoke/deep-link` (the SPA
  rewrite): 200, `text/html`; headers `strict-transport-security`, `x-content-type-options: nosniff`,
  `x-frame-options: DENY`, `referrer-policy: strict-origin-when-cross-origin`; the document has a CSP
  meta equal to `Csp`, before any `<script>`/`<link>`/`<style>`; the CSP header contains
  `frame-ancestors 'none'` and is either the baseline (after PR 4) or equal to `Csp` (before it). The
  "either" lets one smoke version pass across the migration and while production lags staging. For the
  portal: the same four headers and CSP header equal to `PortalCsp`.
- It runs where the smoke check runs today: after staging's deploy (failing stops production) and after
  production's. One-app deploys check that app plus the portal.

## Changes, by PR

- **PR 1 (this one):** this spec, its row in `docs/specs/README.md`, owner steps in `docs/OWNER_STEPS.md`.
- **PR 2, guard and docs** (`packages/infra/` tests + `config.ts`, `stacks.config.json`, docs; agent
  review gate): the `cloudfrontQuotas` table and its validation, `cloudfront-quotas.test.ts`. PLATFORM_SPEC
  "Limits": the table of per-account quotas that scale with apps (distributions 500, not 200) and the
  guard. `docs/ROLLBACK.md`: a stack whose **first** deploy fails is left in `ROLLBACK_COMPLETE`; the
  next deploy deletes and recreates it (CDK does this), nothing to clean up by hand.
- **PR 3, drop the per-app policies** (`packages/infra/`, `tools/smoke/`; gate): the meta in every app's
  page + `CspMeta` output in `AppStack`, and **no** response headers policy on app distributions
  (`SiteHeaders` removed); `PortalCsp` output in `PlatformStack`. Account: 20 → 2 (the portals'), so it
  needs no free slot and unblocks Conductor in production. Until PR 4, app sites send no HSTS, `nosniff`,
  `X-Frame-Options` or `frame-ancestors` (the CSP still applies through the meta; browsers that visited
  keep HSTS). The smoke check checks the meta and skips headers for an app that outputs no `CspHeader`.
- **PR 4, the shared policy** (`packages/infra/`, `packages/manifest/`; gate): `AppHeaders` + SSM
  parameter in `PlatformStack`, every app distribution uses it, `CspHeader` output; `csp.scriptSrc`
  refused; pages must be `.html` outside `assets/`. Account: 4 policies. Smoke checks every header again.

Tests in PR 3: the meta insertion (after `<meta charset>`, escaped, every page, synth error without a
charset or with an earlier element that loads something), no `ResponseHeadersPolicy` in an `AppStack`,
`CspMeta`/`PortalCsp` outputs, smoke-check units including an app with no headers policy yet.

**Changed on 2026-12-05 (owner):** the original order (PR 3 adds the shared policy while the per-app ones
stay, PR 4 deletes them) needed 2 free slots, so it waited on a quota increase. The owner chose a brief
gap in the security headers instead: PR 3 deletes the per-app policies first, PR 4 adds the shared one.

## Merge plan

1. PR 1 (this spec): merged.
2. PR 3 (drop the per-app policies): wait for the Deploy run. It also deploys `stacks-prod-app-conductor`.
   The staging smoke check must find every app's meta before production deploys.
3. PR 4 (the shared policy): right after PR 3's production deploy is green (the header gap lasts until
   this deploys). Don't `deploy-test.yml` its branch before it merges: app stacks need the platform's SSM
   parameter, which only a full deploy creates. Wait for the Deploy run; smoke must pass every header check on staging and production.
4. Owner: open hello and Book Club on production and in the iOS app (staging build): pages load, no CSP
   errors in the console.
5. Owner: CloudFront → Policies → Response headers shows 4 policies of ours (2 per environment).
6. PR 2 (guard and docs): wait for the Deploy run (no stack changes expected).
7. Owner, optional: the pending quota increase to 50 can stay as headroom; delete any `stacks-*-app-<slug>`
   stack whose app is no longer in `apps/` (e.g. `book-club`).

## Owner steps

- Steps 4, 5 and 7 (optional) of the Merge plan (also in `docs/OWNER_STEPS.md`).
- Optional, later: lower nothing. The raised quota stays as headroom.

## Acceptance (agent)

Per PR: `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, both env synths; PR 3 and 4 also
a `deploy-test.yml` run of `hello` with the smoke check green.

## Acceptance (issue)

- Adding an app adds no `ResponseHeadersPolicy` (PR 3's test, kept in PR 4), and the guard covers what an app does add
  (a function, an OAC, a distribution).
- Every app and the portal send the same effective CSP and security headers after PR 4, checked on
  staging by the smoke check (PR 3 checks the meta, PR 4 the headers too).
- The guard fails a PR that would cross a quota, with a test (PR 2).
- PLATFORM_SPEC "Limits" and `docs/ROLLBACK.md` updated (PR 2).
- `stacks-prod-app-conductor` deployed (Merge plan step 2).

## Out of scope

CSP violation reporting; changing any app's CSP values; the portal's own policy; Lambda, API Gateway or
other non-CloudFront quotas.
