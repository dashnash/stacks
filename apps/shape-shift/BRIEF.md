# Shape Shift

Shape Shift, Phase 3 (#179). Full spec: `docs/specs/179-shape-shift.md` (owner decisions settled there).

## What it is for

A game played with the body. A propped-up iPhone (the DashyHQ app) watches the player with its front
camera and is the controller; a desktop browser is the screen. Silhouettes drift toward the player,
who matches each pose with their body before it arrives. The player's live wireframe is on screen
the whole time. Nobody touches the phone after propping it up: a T-pose starts and resumes, and
stepping out of view pauses. It is also a test bench for body tracking, like Mirror: it shows the
frame rate, the phone's heat and the delay from camera to screen, and copies a run log.

## Who uses it

The owner and people they let in, with a desktop browser and an iPhone with DashyHQ 1.2.0 or newer.

## Roles

- **Owner** (`OWNER`): manages access and approvers; plays.
- **Member** (`MEMBER`, default): plays.

## What it tracks

- **Game room** (platform `gameServer`): one `screen` seat (the desktop) and one `phone` seat (the
  iPhone), both the same person's. Nobody else can join a person's room. The room scores the poses.
- **Game results** (the room's results, kept by the platform): per game the mode, length, score,
  Perfect/Good/Miss counts, pauses and calibrations, plus the run's telemetry (latency, frame rates,
  thermal path). Never joints, angles, body measurements or pictures.

Nothing else is stored. No picture ever leaves the phone; only joint and outline coordinates do.

## What signed-out visitors see

The landing page: what Shape Shift is, the safety note, "Sign in" and a link to the demo.

## Look and feel

A dark arcade stage: near-black background, the player's figure in cyan and violet (as in Mirror),
the silhouettes in warm amber that turn green or red limb by limb at the verdict. Big, readable
numbers for the score and countdown, readable from two metres away; small mono numbers for stats.

## User stories

- As a member on a desktop I press Start, read the safety note, and scan the QR code with my iPhone
  in DashyHQ. I prop the phone up and hold a T: it calibrates, counts down and the game starts.
- As a player I match each silhouette with my body before it reaches me, and see which limbs were
  right, my grade and score.
- As a player I step out of view to pause, and come back and hold a T to resume, without touching
  the phone. Staying away for a minute ends the game.
- As a player I play standing (full body) or seated (upper body), switched from the desktop.
- As a player I see why calibration fails ("step back", "the phone is tilted") and can play with
  standard sizes instead.
- As a member I see the capture-to-draw latency, frame rates, and the phone's heat and degrade
  level, and copy the run log for the issue.
- As a visitor I try the demo: a pretend phone plays a whole game by itself.
