# Specs

One file per refined issue: what changes, the decisions the owner settled (don't reopen them), the
owner's manual steps, and how to check the work. An agent should be able to carry one out without
asking anything. Name files `<issue>-<short-name>.md`.

Manual steps for the owner from all open specs are collected in `docs/OWNER_STEPS.md`. A spec with
more than one PR has a **Merge plan** (order, deploy waits, owner steps); sessions merge by it once
the owner approves (`.claude/skills/merge-train/SKILL.md`).

## P2 hardening (November 2026 review)

Seven specs, one PR each, in this order (later ones build on earlier ones and touch the same files):

| Order | Spec | Touches | Needs the owner after merge |
| --- | --- | --- | --- |
| 1 | [#107 `.claude/settings.json` denies](107-claude-settings-deny.md) | `.claude/`, `CLAUDE.md` | no |
| 2 | [#104 No install scripts](104-install-scripts-guard.md) | workflows, `scripts/`, `CODEOWNERS` | no |
| 3 | [#102 Per-route throttles](102-per-route-throttles.md) | `packages/infra` | no |
| 4 | [#106 Spec drift](106-spec-drift.md) | `docs/PLATFORM_SPEC.md`, a docs test | no |
| 5 | [#103 Mac runner split](103-mac-runner-isolation.md) | `ios.yml`, iOS docs | yes: a second runner user on the Mac |
| 6 | [#101 Policy drift check](101-ci-policy-drift-check.md) | `ci-stack.ts`, a new workflow, `deploy.yml` | yes: redeploy `stacks-ci`, set a variable |
| 7 | [#105 Rollback and inventory](105-rollback-and-manual-state.md) | docs, `/api/health`, `tools/smoke` | yes: review the inventory |

PRs 2, 5, 6 and 7 touch `.github/` or `platform/api/`, so each needs the agent review gate (#111).

## Sky Shot (November 2026)

A desktop-screen + iPhone light-gun game, built on game rooms and the Game kit.

| Order | Spec | Touches | Needs the owner after merge |
| --- | --- | --- | --- |
| 1 | [#131 Seats keyed per device](131-device-seats.md) | `packages/api`, `game-server`, `web`, `testing`, `demo` | no |
| 2 | [#132 Sky Shot](132-sky-shot.md) | `apps/sky-shot/` (app task; `motion` needs code-owner review) | no |
| 3 | [#133 Volume buttons (draft)](133-volume-buttons.md) | `native/ios`, `native/protocol`, `packages/native` | open questions first |
| 4 | [#144 Themes](144-sky-shot-themes.md) | `apps/sky-shot/` (app task) | no |
| 5 | [#167 Camera calibration](167-whee-camera-calibration.md) | `native/ios`, `native/protocol`, `packages/native`, then `apps/sky-shot/` | yes: an iOS build with the camera |

## Shape Shift (December 2026)

A body-motion game: a propped-up iPhone tracks the player, the desktop draws their wireframe (#179).

| Order | Spec | Touches | Needs the owner after merge |
| --- | --- | --- | --- |
| 1 | [#179 Body tracking, Phase 1](179-body-tracking.md) | `native/ios`, `native/protocol`, `packages/native`, `packages/manifest`, `scripts/pr-paths.mjs`, then `apps/gyro-gym/` (`body` needs code-owner review) | yes: the device gate with DashyHQ Test 1.2.0 |
| 2 | [#179 Mirror, Phase 2](179-mirror.md) | `apps/mirror/` (new app; `body` needs code-owner review) | yes: the Mirror device gate (iPhone + desktop) |
| 3 | [#179 Shape Shift, Phase 3](179-shape-shift.md) | `packages/body-room` (new), `packages/web`, `packages/native`, then `apps/shape-shift/` (new app; `body` needs code-owner review), then `apps/mirror/` | yes: the Shape Shift device gate (a game standing, a game seated) |

## Conductor (December 2026)

A body-tracking experience: arms steer particles and synthesised music on the desktop, a propped-up iPhone tracks the player (#198).

| Order | Spec | Touches | Needs the owner after merge |
| --- | --- | --- | --- |
| 1 | [#198 Conductor](198-conductor.md) | `packages/body-room` (#196's run-log copy), then `apps/conductor/` (new app; `body` needs code-owner review) | yes: the Conductor device gate (standing and seated, latency posted) |

## Local Bluetooth controllers (December 2026)

The iOS app as a BLE peripheral and the desktop tab as the central, for game input with no network in the path (#177); Whee's Local mode (#176).

| Order | Spec | Touches | Needs the owner after merge |
| --- | --- | --- | --- |
| 1 | [#177 Bluetooth controllers (draft)](177-bluetooth-controllers.md) | this spec, then `packages/game-server`, `web`, `native`, `manifest`, `demo`, `testing`, `native/protocol`, then `native/ios`, then `apps/sky-shot/` (after #176 part A) | yes: decisions and Stage A device checks before code; DashyHQ Test 1.3.0 and Stage B after the iOS release |

## Sharing (November 2026)

| Order | Spec | Touches | Needs the owner after merge |
| --- | --- | --- | --- |
| 1 | [#61 Sharing flows](61-sharing-flows.md) | `native/ios`, `native/protocol`, `packages/native`, `packages/web`, every app's `vite.config.ts`, `apps/mofobookklub/` | yes: try 1.1.0 from TestFlight |

## Monitoring page (November 2026)

| Order | Spec | Touches | Needs the owner after merge |
| --- | --- | --- | --- |
| 1 | [#81 Monitoring on the admin pages](81-admin-monitoring.md) | `platform/api`, `platform/web`, `packages/infra` (IAM, staging boundary), `packages/manifest` | yes: redeploy `stacks-ci`, check the page |

## CloudFront quotas (December 2026)

| Order | Spec | Touches | Needs the owner after merge |
| --- | --- | --- | --- |
| 1 | [#203 CloudFront quotas](203-cloudfront-quotas.md) | this spec, then `stacks.config.json` + an infra test, then `packages/infra`, `tools/smoke` | yes: console check, quota increase, re-run Deploy (before PR 2) |
