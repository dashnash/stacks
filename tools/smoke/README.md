# Smoke check

Runs after each environment's deploy in `deploy.yml` (#100). Staging's result gates production.

```bash
node tools/smoke/smoke.mjs <cdk outputs.json> --env staging|production [--sha <commit>] [--portal <url>]
```

Checks `/api/health` on the portal and every app in the outputs file, the public catalog, and that
the first app's `/api/auth/login` redirects to the platform's `/authorize`, which (signed out)
redirects to the portal's `/#/signin`. Headers (#203): the front page and a deep link of the portal and
every app must be HTML with the CSP `<meta>` the stack outputs (apps). Between the two steps of #203 apps
have no headers policy and output no `CspHeader`: their security headers are skipped, with a warning.
Otherwise every site must send HSTS, `nosniff`, `X-Frame-Options: DENY` and the strict referrer policy,
the CSP header the stack outputs (`CspHeader`, `PortalCsp`; an app without `CspHeader` has no headers policy yet, so only its meta is checked, with a warning)
and, for apps, the CSP `<meta>` it outputs (`CspMeta`) ahead of every script and stylesheet (header checks retry for
about two minutes: a policy change reaches CloudFront edges late). Each check is tried up to 4 times, 10 s apart. Missing
secrets in a health body are warnings. In maintenance (`stacks.config.json`) only health runs.
Each health answer names its commit (`build`), shown in the table; with `--sha` (Deploy passes the
commit it deployed) a stack on another commit, or one that doesn't say, is a warning: that's how
mixed versions after a partly failed deploy show (`docs/ROLLBACK.md`). After a one-app deploy
(#47) the outputs have no `PortalURL`: Deploy passes `--portal https://auth.<domain>`, and the
catalog must list that app (an archived app looks like a broken registration from outside: its
merges fail the smoke check; deploy them with Deploy → Run workflow, a full deploy). Results go to the log and the job summary. Tests: `npm test -w tools/smoke`.
