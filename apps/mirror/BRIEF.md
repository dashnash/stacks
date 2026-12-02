# Mirror

Shape Shift, Phase 2 (#179). Full spec: `docs/specs/179-mirror.md` (owner decisions settled there).

## What it is for

A propped-up iPhone (the DashyHQ app) watches the player with its front camera, and a desktop browser
draws their live skeleton and outline, like a mirror. It is the pipe Shape Shift (Phase 3) will be
built on, and a test bench for it: it measures how long a movement takes from the phone's camera to
the desktop's drawing ("capture to draw"), and shows the frame rate and the phone's heat.

## Who uses it

The owner and people they let in, with a desktop browser and an iPhone with DashyHQ 1.2.0 or newer.

## Roles

- **Owner** (`OWNER`): manages access and approvers; uses it.
- **Member** (`MEMBER`, default): uses it.

## What it tracks

- **Game room** (platform `gameServer`): one `screen` seat (the desktop) and one `phone` seat (the
  iPhone), both the same person's. Nobody else can join a person's room.
- **Run summary** (the room's results, kept by the platform): duration, mode, frames, capture-to-draw
  latency p50/p95/max with its error bound, frame rates, the thermal path and degrade levels. Never
  joints, outlines or pictures.

Nothing else is stored. No picture ever leaves the phone; only joint and outline coordinates do.

## What signed-out visitors see

The landing page: what Mirror is, "Sign in to use it" and a link to the demo.

## Look and feel

A dark, quiet studio: near-black background, the figure in bright cyan (skeleton) and soft violet
(outline), small mono numbers for the stats. The 9:16 portrait box is the hero; everything else stays
out of its way.

## User stories

- As a member on a desktop I press Start; a QR code appears. I scan it with my iPhone and open it in
  DashyHQ, allow the camera, and prop the phone up. My wireframe appears on the desktop, mirrored.
- As a member I switch Full body / Upper body, Outline on/off, the phone's preview (inset or full
  screen) and what's drawn (skeleton, outline, both) from the desktop while I move.
- As a member I see "Can't see you" and the figure fade when I step out of view: it never guesses.
- As a member I see the capture-to-draw latency (p50/p95, with its error bound and where the time
  goes), the frames per second reaching the desktop, and the phone's heat and degrade level.
- As a member I copy the run log as text for an issue.
- As a member who opened the link in Safari, or with an older DashyHQ, or with the camera off, both
  screens tell me what to do.
- As a visitor I try the demo: a pretend phone (synthetic poses) drives the desktop view, no phone
  needed.
