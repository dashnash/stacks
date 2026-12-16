---
name: owner-ask
description: Record every question to the owner in the decision ledger (homelab#1113). Ask with one recommendation first, answerable in one word, post the owner-ask marker on the issue or PR, and post the owner-answer the moment the answer comes. Use before asking the owner anything (a design, plan or scope choice, an owner step, a recovery, a hold, starting or picking work, a device) and when they answer. Not for PR approvals, which are read from GitHub reviews.
---

# /owner-ask

The owner's decisions are measured before any of them is delegated (homelab#1113; spec: homelab's
`docs/projects/decision-ledger/spec.md`). Every question you put to them is a record: what you recommended,
what they answered, and later whether the work it governed failed. Helper: `scripts/owner-ask.mjs`, a port of
homelab's `owner_ask.py` held to its output (`tools/app-conformance/tests/owner-ask.test.ts`). It has no token
and calls no API: it prints a comment body, and you post it.

## The rule

Every question to the owner goes through `owner-ask`: recommendation first, answerable in one word.
Post the answer the moment it comes.

## What is an ask

| Class | Kind (`--kind`) | For example |
|---|---|---|
| T3 | `design-choice`, `plan-choice`, `scope-choice`, `label-choice` | which table holds it; which PR first; whether X is in scope |
| T4 | `owner-step:aws`, `:secret`, `:bootstrap`, `:gitea-setting`, `:dispatch`, `:sudo` | "enable the AWS account", "set the Actions secret" |
| T5 | `recovery:redispatch`, `:rerun`, `:runner` | "re-run the failed job?" |
| T6 | `coordination:hold` | "hold #210 until #211 lands?" |
| T7 | `session:start`, `:next-issue`, `:dialog` | "start on #204?" |
| T8 | `physical:hardware`, `:device` | "open the app on your phone" |

- The kinds are the ledger's own, shared with homelab: a GitHub repository or Actions setting is
  `owner-step:gitea-setting` (a forge setting), a Google or Apple console step `owner-step:bootstrap`.
- A permission ask ("may I run X?") takes the class of X.
- **PR approvals (T1, T2) need no marker:** the ledger reads them from the owner's reviews. Record one only
  when the owner answers an approval in chat with changes ("fix X first"): then an `approve-pr:area/<x>`
  ask on the PR, answered `partial`, replaces the review's record.
- Not an ask: a status report, or a question you can settle from the code, the spec or a sensible default.

## Ask

1. **Where:** `--ref` is the issue or PR the decision is about, `--repo` is `dashnash/stacks`. `--session`
   is the Morpheus slug when the session runs at `~/Morpheus/<slug>` itself; anywhere else (a repo
   subfolder included), the Claude session id.
2. **Run the helper and post its body** in one command, as a comment on `--ref`, as `dashnash-agent` (the
   ledger reads stacks markers only from that account). Short options, `--rec` one of them, `--why` one
   clause, then `gh pr comment` on a PR or `gh issue comment` on an issue:

   ```bash
   node scripts/owner-ask.mjs ask --repo dashnash/stacks --ref '#204' --session stacks-204-uploads --kind design-choice --q "Where do uploads live?" --option bucket --option table --rec bucket --why "photos never go in git or a table" | gh issue comment 204 --body-file -
   ```

   The body goes straight to the comment, unchanged; the ask's id and the second it was asked print on
   stderr: keep both. Each run makes a new id, so never post a second run's body, and never edit a
   posted marker: the ledger notices, and an edited record counts for nothing.
3. **Ask in chat in the same words,** recommendation first. With `AskUserQuestion`, put the recommended
   option first, marked "(Recommended)", with the same question and options.

- Several questions at once: one `ask` per question, each posted as its own comment.
- Asked in chat before you recorded it: add `--asked <UTC time>` (`2026-12-15T20:12Z`), at most a day back.

## Answer

The moment the answer comes, before any other work:

1. **Find the answer's `via`.** A chat answer: run, with the ask's id, the `asked` time `ask` printed
   and the ask's `--session`,

   ```bash
   node scripts/owner-ask.mjs via --id d-20261215T2012Z-1a03 --after 2026-12-15T20:12:40Z --session stacks-204-uploads
   ```

   It prints `chat:<session>/<uuid>` of the owner's first message after the ask (one sent mid-turn
   counts; a `!` or `/` command does not), and its time on stderr. It reads the Claude transcripts on this
   machine, so run it where the session runs. It refuses (exit 3) rather than guess: without `--after`
   when that message is in the ask's minute, and when several sessions of the slug have one (add
   `--in-session <the Claude session id you asked in>`; keep `--session` as in the ask, or the answer
   won't verify). If the message is not the answer, find the answer's uuid in the transcript instead.
   An answer on GitHub is `github:<comment URL>`.
2. **Judge the match** against your recommendation: `yes` the recommended option as it stands;
   `partial` it with a changed parameter or an added condition; `no` another option, or a rejection.
   With no recommendation, give the option chosen and `no` (the ledger leaves it out of agreement).
3. **Record it** on the same issue or PR:

   ```bash
   node scripts/owner-ask.mjs answer --id d-20261215T2012Z-1a03 --answer bucket --match yes --via chat:stacks-204-uploads/63b06834-9933-478c-a37f-7020191e6050 | gh issue comment 204 --body-file -
   ```

   `--answer` is the option chosen, or a few words of your own. Transcripts are private: never copy the
   owner's chat text into an issue.

## A bug traced to a merged PR (F3)

When a bug is traced to a merged PR (the issue or its evidence names the PR; never guess), post on the
bug's issue:

```bash
node scripts/owner-ask.mjs outcome --pr dashnash/stacks#204 --f F3 --ref dashnash/stacks#210 | gh issue comment 210 --body-file -
```

Every decision that PR carries then counts as failed. Only the owner can exclude one (`--exclude`,
posted from their account).

## Never

- Put a marker in a code block or quote one: markers in code are documentation and are skipped.
- Post an ask for a decision you already took yourself, or an answer the owner didn't give.
