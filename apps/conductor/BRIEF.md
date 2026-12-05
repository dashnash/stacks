# Conductor

Conductor (#198). Full spec: `docs/specs/198-conductor.md` (owner decisions settled there).

## What it is for

A body-tracking experience with nothing to fail. A propped-up iPhone (the DashyHQ app) watches the
player with its front camera; a desktop browser is the screen and the speakers. The player's hands
are the batons: they pull and swirl a field of particles and shape music synthesised in the browser.
Height sets pitch and colour, speed sets loudness and particle flow, spread adds harmony, and
gestures (both hands up, a sweep, holding still, arms down) begin, swell, change the chord, sustain
and rest. Nobody touches the phone after propping it up. It is also a test bench for continuous
control and audio: it shows the delay from camera to screen and to sound, and copies a run log.

## Who uses it

The owner and people they let in, with a desktop browser and an iPhone with DashyHQ 1.2.0 or newer.

## Roles

- **Owner** (`OWNER`): manages access and approvers; plays.
- **Member** (`MEMBER`, default): plays.

## What it tracks

- **Game room** (platform `gameServer`): one `screen` seat (the desktop) and one `phone` seat (the
  iPhone), both the same person's. Nobody else can join a person's room. The room relays the
  phone's joints to the desktop; the desktop makes the particles and the sound.
- **Session results** (the room's results, kept by the platform): per session the mode, length,
  pieces and sections played, gesture counts and pauses, plus the latency to screen and to sound and
  the run's telemetry. Never joints, positions, body measurements, pictures or audio.

Nothing else is stored. No picture ever leaves the phone; only joint and outline coordinates do.

## What signed-out visitors see

The landing page: what Conductor is, the safety note, "Sign in" and a link to the demo.

## Look and feel

A night concert hall: a near-black stage filled with glowing particles in the piece's palette
(amber and rose, deep blue and teal, red and violet). A soft trace of the player's arms over it. Big,
quiet type for the piece and section, readable from two metres; small mono numbers in a drawer for
the stats.

## User stories

- As a member on a desktop I press Start, read the safety note, and scan the QR code with my iPhone
  in DashyHQ. I prop the phone up and raise both hands: the music begins.
- As a player I move my hands and the particles and music follow: higher is higher, faster is
  louder, wider is richer. Nothing I do sounds wrong.
- As a player I sweep an arm to change the chord, raise both hands to swell, hold still to sustain,
  and lower my arms to rest; I raise my right hand alone to change the piece.
- As a player I step out of view and the music fades to a soft drone until I come back.
- As a player I play standing or seated, switched from the desktop.
- As a member I see the delay from camera to screen and to sound, the frame rates and the phone's
  heat, and copy the run log for the issue.
- As a visitor I try the demo: a pretend phone conducts by itself.
