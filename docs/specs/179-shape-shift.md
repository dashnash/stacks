# Shape Shift: the game (Phase 3)

**Kind:** a platform PR that pulls Mirror's room code into a shared package, then an app task (a new
`apps/shape-shift/`, built with `/new-app`) that declares the sensitive `body` capability, so its PR
goes from a non-`app/` branch and gets code-owner review (`scripts/pr-paths.mjs`). Issue #179,
Phase 3 only. It builds on Phase 1 (`docs/specs/179-body-tracking.md`, `packages/native/README.md`
"Body") and Phase 2 (`docs/specs/179-mirror.md`, `apps/mirror/`). Phase 4 (peer hosting #176,
Bluetooth #177, two players, 3D) is not in this spec.

## Why

The owner's goal: a game played with the body. A propped-up iPhone watches the player and is the
controller, and the desktop is the screen. Silhouettes drift toward the player, the player matches
each one with their body before it arrives, and their live wireframe is on screen the whole time.
Mirror already carries the joints from the phone to the desktop through a room and measures the
delay. Shape Shift adds calibration, poses, scoring, pacing and a hands-off way to control the game.

## Decisions the owner settled (don't reopen)

Everything in the Phase 1 and Phase 2 specs: front camera, phone upright in portrait, **unmirrored**
coordinates (pages mirror only when drawing), absent joints never guessed, the biggest body followed
(`people` flags more), seated mode has no waist, degrading on purpose when the phone is hot, no
picture ever leaves the phone, Mirror's wire format (joints quantised to 0-999, a 64-point outline,
`tickHz: 60`) and room ownership (the room is its creator's; nobody else's seat gets frames). From
the issue: iPhone with DashyHQ only; **both full-body (standing) and upper-body (seated) modes**; 2D;
**rooms first, no Bluetooth**; the game is Shape Shift.

**Status of Phases 1 and 2:** both are merged and released, but **neither device gate has been run**.
Nothing here is measured on a phone. Every number below is a **default this spec chooses** or is
**computed** from the formats, and is labelled so. Shape Shift is built and merged on `fakeBody` and
the demo. Phone numbers come only from the owner's pasted run logs at the gate.

## Choices this spec makes (the owner may change them before code)

### Reuse, not copy

Shape Shift needs what Mirror has: the QR pairing, the phone's page (camera permission, starting
`native.body` with the room's settings, sending packed frames and stats, explaining errors), the
wire format and its checks, the clock sync and capture-to-draw latency, the canvas drawing with its
fade, and the run log's telemetry. `apps/*` may not import another app, so copying would give two
versions of the same validation and latency code. Instead, **one platform PR first** moves that code
into a package both apps use:

- **New package `@stacks/body-room`** (`packages/body-room/`), ported from Mirror with Mirror's tests:
  - `@stacks/body-room` (no React; safe in a game server and the browser): `pack`, `unpack`,
    `validInput` and the wire types and constants (`game/wire.ts`, the shared half of
    `game/protocol.ts`); `ClockSync`, `percentile`, `latencyParts` (`game/clock.ts`); the phone
    statuses, `validStats` and `statusOf`; `drawFigure`, `fadeStep` and `Stage` (`web/src/draw.ts`,
    `stage.ts`); `RunLog` (`web/src/log.ts`), with a hook for an app's own lines.
  - A **room helper**, the `PhoneLink` class, for an app's `defineGame`: the room owner (the first to join),
    the owner's `phone` seat, accepting and keeping the newest valid frame, ping and pong, the phone's
    status and `away`, relaying stats to the owner's `screen` seats, and refusing anyone else's seat
    (`notYours`). Mirror's `game/server.ts` does all of this inline today; the helper is that code
    with Mirror's server tests.
  - `@stacks/body-room/react`: `useRoomClock`, and `useBodyPhone({ app, live, sendEvent, sendInput,
    settings, prompt })`, which is the logic of Mirror's `Phone.tsx` without its markup (it returns
    the status and message, `stop()` and `startAgain()`). The words for each status take the app's name: "This is someone
    else's Shape Shift", "Open this link in DashyHQ".
- **`QrCode` in `@stacks/web`**: the QR encoder that Sky Shot and Mirror each copied (`web/src/qr.ts`),
  as a component with its tests. Their copies stay until their own follow-ups.
- **`fakeBody` takes any synthetic pose** (`@stacks/native`): `fake.set(points)` sets the joints
  directly (0-1, unmirrored, absent when left out) until `pose(name)` is called again. The demo needs
  it to strike each silhouette, and its six fixed poses can't. Synthetic only, as before.
- **Mirror is not touched in that PR.** #187 and #188 (the Phase 2 session's) are open and change
  Mirror's `game/server.ts`, `protocol.ts` and `App.tsx`. Once they merge, a second platform PR moves
  Mirror onto the package and deletes its copies, with Mirror's tests green (Merge plan step 5). Its
  `wire` and `draw` tests went to the package in the first PR (each of them is in
  `packages/body-room/tests/`), so step 5 deletes Mirror's copies of them; the rest change only their
  imports. The package is ported from `main` as it is when the platform PR opens; if #187 has merged
  by then, from that.
- What stays in Shape Shift: angles, poses, scoring, calibration, pacing, the game's state machine,
  the silhouettes and the screens.

### The app

- **Slug `shape-shift`, name "Shape Shift"**, tagline "Match the shape before it reaches you.",
  category Games. Built with `/new-app`, so it has the template's sign-in, `<AccountMenu />`,
  `<BuildVersion />`, demo and tests.
- Manifest: `"modules": ["realtime", "gameServer"]`, `"native": ["body", "screen"]`, `"gameServer":
  { "maxRooms": 2, "maxPlayers": 3, "idleMinutes": 10, "maxHours": 1 }`, as Mirror's.
- **Who may play: `private`**, roles `OWNER` (manages access and approvers) and `MEMBER`
  (`defaultRole`, plays), the owner's Gmail in `owners`. Private for the same reason as Mirror: it
  streams a person's body, and it is a test bench. `publicRoutes: ["/"]`: signed out, the landing page
  says what it is and links to the demo.
- **The room is its creator's**, as in Mirror: the first seat to join owns it; anyone else's seat is
  told "This is someone else's Shape Shift" and gets nothing. One `screen` and one `phone` seat;
  `maxSeatsPerUser: 2`; `maxPlayers: 3` leaves a spare so a refused stranger can't block the phone.
- **A room ends 60 s after its desktop goes** (the rule #187 adds to Mirror, for the stuck rooms the
  owner hit): when the `screen` seat leaves (the runtime lets it go 20 s after it drops), the game
  pauses, and 60 s later the room ends with its results. A desktop that comes back in time carries on.
- No app API data beyond the template's. A game's summary goes on the room record as its `results`.

### Setup and calibration

1. **Desktop:** Start creates the room (pre-warmed on the title, as in Whee and Mirror) and shows the
   **safety note** (below), the QR code and a 4-character code.
2. **Phone:** scanning the QR opens the phone page in DashyHQ, which asks for the camera and starts
   tracking with the room's settings (Mirror's flow, from `useBodyPhone`). The phone's own preview
   shows the framing line and, through `prompt`, "Hold a T to start. Step out of view to pause."
3. **Framing:** the desktop shows the live wireframe and the mode's guide: **"Step back until your
   feet show"** (full body) or **"Sit back until both hands show"** (upper body). Prop the phone
   upright in portrait, about chest high. The T's arm span sets the distance in both modes: about
   2-2.5 m away, seated too (an estimate from the front camera's field of view, not measured; the gate
   measures it). Earlier drafts said 1 m seated, which is too close for a T to fit.
4. **Calibration: hold a T** (arms straight out to the sides) for **1 s**. The room checks every frame
   (by capture time) and the hold passes when, for 1 s with gaps of at most 120 ms:
   - all of the mode's **scoring joints** are present (below);
   - both arms are straight and level: each upper arm and forearm within 25° of horizontal;
   - the phone isn't tilted much: the shoulder line within **10°** of level (the measured tilt is
     then taken off every angle);
   - the player fits with room to move: every scoring joint at least 3% inside the picture, and room
     above the head for raised arms (shoulder height minus the measured arm length is still 3% inside
     the top);
   - the distance is sensible: standing, nose to ankles spans 30-92% of the picture's height; seated,
     shoulder to shoulder spans 12-45% of its width (widened from 45% and 18% in the PR: at the
     distance a T needs, the body is smaller than first computed).

   It measures each bone's length (in pixels), the tilt and the arm span. These are used to **draw
   the silhouettes at the player's own proportions** (angles are what is scored, so scoring doesn't
   need them). They are kept in the room's memory and sent only to the owner's screen; they are never
   logged or stored.
5. On a pass: "Calibrated", a **3-2-1 countdown**, and the game starts. Nobody touches anything.

**When calibration fails**, nothing breaks and nobody needs the phone:

- While the T is held but a check fails, the desktop names the failing check in plain words, with a
  ring showing the hold: "Your feet are out of the picture: step back", "Your hands would leave the
  picture when raised: step back", "Come closer", "Straighten your arms", "The phone is tilted: prop it
  straight" (re-propping is still setup: hands-off starts after the first calibration), "Can't see
  your left wrist". `people > 1` adds "N people in view: the biggest is followed".
- It keeps trying. After **60 s** without a pass it says "Calibration didn't work" with the most
  frequent reason, and the desktop offers **Try again** and **Play with standard sizes** (the
  silhouettes use default proportions, no tilt correction; scoring is the same). The run log records
  each attempt and reason (never a measurement).

### Hands off the phone

After the first calibration the phone is never touched. Everything is either the body or the desktop.

| Action | With the body | On the desktop |
| --- | --- | --- |
| Start a game | Hold a T for 1 s (calibrates, then 3-2-1) | Start game |
| Pause | **Step out of view** (seated: drop both hands out of view) | Pause (or Space) |
| Resume | Come back and hold a T for 1 s (re-checks calibration), then 3-2-1 | Resume (or Space) |
| Recalibrate | Every resume does | Recalibrate (mid-game it pauses; then only a T goes on, not Resume) |
| Quit | Stay out of view for 60 s while paused: the game ends with its results | End game |
| Next game | Hold a T on the results screen | New game |
| Mode, outline, preview, show | (none) | The switches, as in Mirror |

**How a gesture is told apart from play:**

- The T is read **only when the game isn't running** (before the start, while paused, on the
  results screen). During play a T is just a pose.
- **Pausing is losing tracking**, not a gesture: the frame isn't `isTracked(frame, mode)` (or has
  `people: 0`) for **1.5 s** in a row. No pose can cause it: every pose in the library, drawn at
  default proportions, keeps the mode's scoring joints inside the picture (a test checks each one).
  Seated, both hands dropping into the lap takes away both wrists, which `isTracked` counts as lost
  (5 of 6 needed). A single missed wrist, as Phase 0 saw one frame in three, stays tracked.
- Shorter losses fade the wireframe at once (as in Mirror) but don't pause; the frames don't match,
  so they can cost the silhouette in flight.
- **A pause takes the current silhouette back**: it is not scored, and it starts its approach again
  after the countdown. The game clock stops while paused, so later silhouettes wait too.
- If the phone stops tracking (Stop, background, the seat drops), the game pauses the same way and
  the desktop says why.

### Poses and scoring

**Angles.** A pose is a set of **limb directions**: the angle of each bone in the picture, from its
inner joint to its outer joint, using `size` (x × 720, y × 1280), with the calibrated tilt taken off.
0° is straight down, +90° points to the **player's own left** (the picture's right, as it is
unmirrored), −90° to their right, ±180° straight up. A direction says "arm up" and "arm down"
apart, which an inside joint angle (like the elbow's bend) can't; and like any angle it doesn't
depend on the player's size or distance.

| Feature | Bone | Upper body (seated) | Full body (standing) |
| --- | --- | --- | --- |
| Left / right upper arm | shoulder → elbow | yes | yes |
| Left / right forearm | elbow → wrist | yes | yes |
| Shoulder line | right shoulder → left shoulder, from level (positive: the left shoulder lower) | yes | yes |
| Torso | root → neck | no (no waist seated) | yes |
| Left / right thigh | hip → knee | no | yes |
| Left / right shin | knee → ankle | no | yes |

**Scoring joints:** upper body: neck, shoulders, elbows, wrists (7); full body: those, plus root,
hips, knees and ankles (14). The neck isn't in a feature; it anchors the silhouette and counts for
calibration.

**One frame against one pose:**

- Each feature's error is the difference from the target, wrapped to ±180°.
- **Tolerance:** a feature scores **1 within 20°**, **0 at 40° or more**, and in a straight line
  between. These are defaults (not measured); the gate's run logs show each pose's worst feature
  error, so they can be tuned.
- **An absent joint scores 0** for every feature that uses it, and is shown as absent. It is never
  guessed, and it is never skipped either (skipping would reward hiding a limb).
- The frame's score is the mean over the pose's features for the mode (equal weights). The frame
  **matches** when it is 0.75 or more **and** every feature is present and under 40° (so in full
  body, where the legs and torso agree in most poses, a limb far off still fails the frame). A pose
  and the arms hanging at rest (0-20° out) never match each other; a test holds both.

**Hold time.** A pose counts when matching frames, by capture time, span **400 ms** with no gap over
**120 ms** (about three frames at 30/s, so a dropped wrist one frame in three doesn't break it). The
hold's quality is the mean score of its frames.

**The window and the grade.** Each silhouette arrives at a time `A` on the room's clock. The best hold
**lying inside `A − window` to `A + 150 ms`** (every frame of it captured in that window) counts: **Perfect** (quality 0.9 or more), **Good**
(0.75 or more) or **Miss** (no hold). Points: Perfect 100, Good 60, Miss 0, plus 10 per silhouette of
the current streak of hits (up to +50).

**Where the score is computed: the room.** The phone sends frames, as in Mirror; the room scores
every frame **by its capture time** (`tc`, on the room's clock), so the network's delay doesn't move
the player's timing. The room decides each silhouette at `A + 150 ms + budget` (below), to let late
frames arrive; a frame that arrives after that is counted in the log as late and ignored. The
calibration check and the pause rule run in the room too, on the same frames. The phone and desktop
only send and draw.

**How the result reaches both screens:** a reliable event to the owner's seats, `{ verdict: { i,
pose, grade, points, total, streak, features } }`, where `features` gives each feature as hit, close
(between 20° and 40°), off or absent. Both snapshots carry the game's state and score. The desktop
colours the silhouette's limbs by `features` and shows the grade; the phone page shows the grade and
score (visible with the inset preview).

**The pose library** (targets in degrees; L/R are the player's own; full-body versions keep the legs
straight down, 0°, and the torso upright, 180°, unless given):

| Pose | Upper arms L / R | Forearms L / R | Shoulders | Legs, torso (full only) | Versions |
| --- | --- | --- | --- | --- | --- |
| T | 90 / −90 | 90 / −90 | 0 | | both |
| Reach (a Y) | 150 / −150 | 160 / −160 | 0 | | both |
| Goalpost | 90 / −90 | 180 / 180 | 0 | | both |
| Wings down | 55 / −55 | 55 / −55 | 0 | | both |
| Left up | 170 / −90 | 175 / −90 | 0 | | both |
| Right up | 90 / −170 | 90 / −175 | 0 | | both |
| Lean left | 40 / −170 | 30 / 140 | 10 | torso 165 | both |
| Lean right | 170 / −40 | −140 / −30 | −10 | torso −165 | both |
| Crown (hands on head) | 135 / −135 | −120 / 120 | 0 | | both |
| Star | 120 / −120 | 120 / −120 | 0 | thighs 30 / −30, shins 30 / −30 | full |
| Hands on hips | 30 / −30 | −40 / 40 | 0 | | full |

The exact numbers are the PR's to tune against the fake's drawings and then the gate; the shapes and
which versions exist are this spec's. Seated games use the 9 upper-body versions, standing games the
11 full-body ones.

**Safety in the library:** no pose needs a jump, a squat, standing on one leg, or a step toward the
screen; Star is a step to the side with both feet down; the leans are a gentle side bend (about 15°).

**A game:** 12 silhouettes in a seeded shuffle of the mode's library (no pose twice in a row, T and
Reach first), in three levels of four. About a minute of play plus countdowns.

### Pacing and latency

The player sees their own wireframe late by the capture-to-draw latency, so they need time inside
the window to see and correct. The silhouettes' schedule isn't delayed (it runs on the room's clock),
and the scoring uses capture time, so latency costs the player feedback, not timing.

- **The latency budget** is a setting: the p95 capture-to-draw the game is paced for. **Default 250
  ms, assumed** (Phase 0 measured only capture to the phone's result, p95 about 60-70 ms, and the room
  in us-east-1 adds two network legs; nothing has measured capture to draw yet). The desktop has it
  under Settings (150-600 ms in 50 ms steps), the run log records it, and **the gate sets it** from the
  measured p95, rounded up to 50 ms, in a one-line PR on the owner's word.
- **Floors from the budget `B`:** the window is at least `400 ms + 3 × B` (a hold plus time to see,
  correct and see again); a silhouette is visible at least `window + 1.5 s`; the room decides `B` after
  the window closes.

| Level (silhouettes) | Visible for | Between arrivals | Window (B = 250 ms) |
| --- | --- | --- | --- |
| 1 (1-4) | 5.0 s | 6.0 s | 2.0 s |
| 2 (5-8) | 4.0 s | 5.0 s | 1.5 s |
| 3 (9-12) | 3.0 s | 4.0 s | 1.2 s |

With a larger budget the floors lengthen the windows and the times between arrivals, never shorten
them. **Live check:** when the last 10 s of measured capture-to-draw p95 is over the budget, the
desktop shows "Lag p95 N ms is over the game's budget of B ms" and the run log notes it. The game
doesn't change its pace mid-game.

### Display (desktop)

- Mirror's 9:16 box, mirrored for display, with the player's skeleton, outline or both, **switchable
  live** (S, O, B, and buttons). The silhouette is drawn **over** it, mirrored the same way, as a
  translucent figure with thick limbs at the player's calibrated proportions, anchored at their neck.
  It **drifts toward the player**: it starts small and faint in the middle and grows to life size at
  its arrival time. At the verdict its limbs light up hit, close, off or absent, with the grade and
  points. The next pose's name shows in the corner.
- **Lost tracking fades and pauses, never guesses** (Mirror's fade, then the pause after 1.5 s):
  "Can't see you" with the mode's framing line; "Paused: come back and hold a T". Absent joints and
  bones are never drawn.
- Beside the box: score, streak, silhouette N of 12, the state (calibrating, 3-2-1, playing, paused,
  results), and the controls. The **phone's stats** as in Mirror: frames reaching the desktop and the
  phone's page, `tracked`, latency p50/p95 with its bound and its parts, Vision p50/p95, thermal state,
  **degrade level**, outline on or off, and `people`.
- **Results:** total, best streak, Perfect/Good/Miss counts, and each silhouette's grade, then "Hold
  a T for another game".
- **The phone page** (seen with the inset preview): the state in large type ("Hold a T", "3", the
  score, "Paused") and the last grade. Under the full-screen preview the app's own overlay shows the
  framing line, the prompt and "Tracking"/"Can't see you". The **preview default is `inset`**, as in
  Mirror, until Phase 1's gate shows whether the full-screen preview slows the page.

### Telemetry

As in Whee and Mirror: live on the desktop, logged, and copied for the issue.

- **Live:** Mirror's numbers (above), plus late frames (arrived after the room decided) and the
  budget check.
- **Run log, Copy** (Mirror's run log from `RunLog`, plus the game's lines): the app version, mode,
  budget, and calibration attempts with their time and failing reasons; per silhouette: pose, grade,
  points, hold length, quality, the worst feature and its error in degrees, how long after `A` it was
  decided, and late frames (per silhouette on the result line: frames arrive late after the
  verdict); the lag check going over the budget and back; pauses with their cause and length; the final score; and Mirror's
  telemetry over the game (latency p50/p95/max with its bound, frames per second to the desktop and
  to the phone's page, per-minute `tracked`, the thermal path, degrade levels). **No coordinates, no
  body measurements, no phone name, no picture.**
- **Room results** (when the room ends): `{ v: 1, startedAt, games: [{ mode, seconds, score, max,
  perfect, good, miss, pauses, calibrations, budget }], telemetry }`, with `telemetry` Mirror's
  `RunSummary`. No joints, no angles, no body measurements.

### Safety

- **On the desktop before the QR code** (and on the landing page): "Clear about 2 m around you. Shape
  Shift never needs a jump, a squat or a step toward the screen; if a pose doesn't feel
  right, skip it. Put the phone on something steady where it can't fall." Pressing **Start** goes past it.
- The library avoids jumping, lunging, squatting and balancing (above). The framing check in
  calibration keeps the raised arms inside the picture, so the player doesn't drift toward the
  screen to stay in view.
- Pausing is walking away, so stopping is always the safe, natural move.

### The wire (additions to Mirror's)

The phone's input, stats, statuses and ping are exactly Mirror's (from the package). New:

- **Screen snapshot** gets `g`: `{ st, i, n, sil, sc, sk, b, cal? }`: the state (`lobby`, `calib`,
  `count`, `play`, `paused`, `over`), the silhouette index and count, the visible silhouettes as `[pose,
  A, visibleMs]` (at most 2), score, streak, budget, and during calibration the hold's progress and the
  failing check's code. **Computed:** about 120 B, so the largest screen snapshot is about 860 B
  (Mirror's 740 B plus this), under the runtime's ~1 KB guidance; a test holds it there.
- **Phone snapshot** gets `g: { st, sc, cd?, pc?, next? }` (state, score, countdown, pause cause, and
  the first visible silhouette as `[pose, ms to arrival, index]`, which the demo's autopilot reads):
  under 150 B. The last grade comes from the `{ verdict }` event, which goes to both seats.
- **Events from the screen:** `{ game: 'start' | 'pause' | 'resume' | 'recalibrate' | 'end' | 'new' |
  'standard' }` and `{ budget: ms }`. **From the room:** `{ verdict }` (above), `{ cal: { prop, tilt, standard?, again? }
  }` (to the owner's screen only; `again` when re-sent to a desktop that rejoined), `{ phase: { st, pc?,
  why?, fail?, fresh? } }` for the run log (`fail`: calibration gave up; `fresh`: a new game's
  countdown), `{ over: results }`. All checked as Mirror checks its events; only
  the owner's seats are listened to.

### Errors, explained (desktop and phone)

Mirror's table holds (browser instead of the app, an older DashyHQ, camera off, `body` refused, Stop,
camera busy, the phone in the background, the phone seat dropping, someone else's room), with the
app's name. Each of them **pauses** a running game. New:

| What | Desktop says |
| --- | --- |
| Calibration check failing | the failing check, as above; after 60 s "Calibration didn't work" with Try again and Play with standard sizes |
| Tracking lost for 1.5 s | "Paused: come back and hold a T" |
| Latency over the budget | "Lag p95 N ms is over the game's budget of B ms" |
| The desktop leaves | (the phone) "The screen left: the game is paused, and ends in 60 s" |

### Demo mode and tests

- **Demo:** one page, as Mirror's: the desktop view on the left and a pretend iPhone on the right, the
  room running in the page. The phone is `fakeBody({ wobble: false })` through `installFakeNative`.
  An **autopilot** reads the coming silhouette and eases the fake (`fake.set`) into its pose, built at
  default proportions from the target angles, about a second before it arrives. It is scripted to show
  everything: most silhouettes **hit** (Perfect or Good), some **miss** (a wrong pose, or arriving
  late), one has a wrist absent one frame in three, and once it **steps out** (a pause) and comes back
  with a T (resume). Number keys strike library poses by hand, T strikes a T, N is nobody, drag moves.
  Seated games use the upper-body poses. `#/autoplay` plays a whole standing game, so `verify-app`
  screenshots show a silhouette, a wireframe and the results. **Synthetic poses only; no recording of
  a real person goes in git.**
- **Tests** (Vitest):
  - **Scoring** (`game/score.ts`), against frames built at known angles: each feature's angle per
    mode (and that left is the player's left); the tilt correction; the tolerance edges (19.9°, 20°,
    30°, 40°, 40.1°, wrapping past ±180°); an absent joint scores 0 for its features and is reported
    absent; upper-body poses ignore legs and torso; the hold (exactly 400 ms, a 120 ms gap, a 121 ms
    gap, a wrist missing one frame in three); the window edges at `A − window` and `A + 150 ms`; the
    grades and points with streaks.
  - **Calibration:** a pass at default proportions per mode; each failing check named (feet out, no
    headroom, too close, too far, bent arms, a 12° tilt); the tilt taken off later angles.
  - **The library:** every pose at default proportions scores Perfect against itself and keeps the
    mode's scoring joints inside the picture with the margin; no two poses in a mode match each other.
  - **The room** with `playGame`: a whole game from lobby to results; the T starts it and only when not
    playing; pausing after 1.5 s of lost tracking and not after 1.4 s; the silhouette taken back; the
    paused clock; quitting after 60 s away; every desktop control; scoring by capture time with a late
    frame ignored; verdicts to both seats; the budget's floors; ending 60 s after the desktop goes;
    someone else's seat refused; the largest snapshot under 1 KB.
  - **The desktop and the phone page:** the silhouette and wireframe drawn mirrored; Show switches
    live; the fade and pause on `nobody`; each error and calibration message; Copy's text (and that it
    holds no coordinates or measurements); the phone page's states.
  - **The demo** plays a whole game to results with the fake (hits, misses, the pause and resume).
  - `npm run verify-app -- shape-shift` passes with no phone.
- **The platform PR's tests:** Mirror's wire, clock, stage, log and server tests, moved to the package
  and run against `PhoneLink`; `useBodyPhone` with the fake (every status); `QrCode` (Mirror's QR
  tests); `fakeBody.set` (custom joints, absent ones left out, back to `pose()`).

## What changes

**Platform PR (step 2):** `packages/body-room/` (new, with its README as an API cheat-sheet),
`packages/web` (`QrCode`, README), `packages/native` (`fakeBody.set`, README), `docs/PLATFORM_SPEC.md`
(the package list). No app changes.

**App PR (step 3), `apps/shape-shift/` only:** `app.manifest.json`, `BRIEF.md`, the template's `api/`;
`game/protocol.ts` (the game's types), `game/angles.ts`, `game/poses.ts`, `game/score.ts`,
`game/calibrate.ts`, `game/pacing.ts`, `game/server.ts` (`defineGame` with `PhoneLink`); `web/src/`:
`App.tsx`, `Screen.tsx`, `Phone.tsx`, `silhouette.ts`, the run log's game lines, the demo and its
autopilot, `demo/setup.ts`; tests as above. If an SDK gap turns up, the work stops for a separate
platform PR.

**Mirror PR (step 5):** `apps/mirror/` imports `@stacks/body-room` and `QrCode` and deletes its own
copies; its behaviour doesn't change. Its tests change only their imports, apart from the `wire` and
`draw` tests, which the package already carries (deleted from Mirror).

## Merge plan

1. **Spec PR** (this file and `docs/specs/README.md`'s Shape Shift table). **The owner reviews and
   approves before any code.** Docs only; wait for Deploy.
2. **Platform PR: `@stacks/body-room`, `QrCode`, `fakeBody.set`.** `@dashnash` code-owner review, and
   an agent review (`/code-review`) of its head with the findings answered on the PR. Merged by the
   merge train once the owner approves its head and `check` is green; wait for Deploy. Safe on its own:
   nothing uses the package yet.
3. **App PR: Shape Shift** (`apps/shape-shift/`), from a non-`app/` branch because it adds the
   sensitive `body` entry, so it gets `@dashnash`'s code-owner review. `Part of #179` (never `closes`).
   Merged by the merge train; wait for Deploy (staging and production smoke checks). Safe on its own:
   a new app. Safe before a phone has 1.2.0: older apps get "Update DashyHQ".
4. **Owner step:** the Shape Shift device gate below. The numbered steps are posted on #179 after
   step 3.
5. **Platform PR: Mirror on `@stacks/body-room`**, after #187 and #188 have merged (rebased on them).
   `@dashnash` review. Not needed for the gate; it can go before or after step 4.

The Phase 1, Phase 2 and Phase 3 gates are independent: any can run first. If Phase 1's gate shows
the full-screen preview slows the page, the inset stays the default; if not, a one-line PR makes
`full` the default for Mirror and Shape Shift on the owner's word.

## Owner steps

- Review this spec: the shared package and its platform PR first; the slug and name; `private` with
  Owner/Member; the T to start and resume and stepping out to pause; limb directions with full credit
  within 20° and none at 40°, a 400 ms hold; the pose library; 12 silhouettes a game; the assumed 250
  ms latency budget; the safety note.
- After step 3, the gate (about 25 minutes; the exact numbered steps are posted on the issue then):
  1. On the desktop, open Shape Shift (staging), sign in, read the safety note, Start. Scan the QR with
     the iPhone and open it in **DashyHQ Test** (1.2.0 or newer). Allow the camera.
  2. **Standing, full body:** prop the phone upright in portrait about 2-2.5 m away, off charge. **From
     here, don't touch the phone.** Step back until your feet show and hold a T: it calibrates and
     counts down. Play a whole game. Partway through, step out of view (it pauses), then come back and
     hold a T (it resumes). On the results screen, Copy the run log.
  3. **Seated, upper body:** on the desktop, switch to Seated (upper body). Re-prop the phone for
     sitting, far enough for a T to fit (the calibration says "Come closer" or "Sit back") (setting it up again is allowed between games), then don't touch it. Hold a T and play a
     whole game. Copy the run log.
  4. The explained cases, after the two games: stand too close and hold a T (calibration says why);
     press Stop in the app; switch DashyHQ to the background and back; turn Camera off for DashyHQ
     Test and start; open the QR link in Safari. Each is explained on the desktop, and a running game
     pauses.
  5. Paste both run logs and both scores, a yes/no per check, and whether the phone was touched during
     either game.

## How to check the work

- `npm test`, `npm run typecheck`, `npm run lint`; `tools/app-conformance`; `npm run verify-app --
  shape-shift` (and `-- mirror` after step 5); `cd infra && npx cdk synth -c env=staging -c
  app=shape-shift` (the game bundles with the package).
- The gate passes when, from the owner's pasted logs: a whole game was played standing and another
  seated without touching the phone after propping it; both scores and run logs (rate, latency
  p50/p95 with its bound, thermal path) are posted; and the cases in step 4 are explained, not broken.
  The measured p95 sets the latency budget, and the per-pose errors tune the tolerance, in follow-ups
  on the owner's word.

## Acceptance (Phase 3)

- [ ] This spec is merged, with the owner's choices recorded.
- [ ] Gate (owner, real iPhone + desktop browser): a whole game played standing and another seated
      without touching the phone after propping it; scores and the run logs (rate, latency p50/p95,
      thermal path) posted from what the owner pastes.
- [ ] Lost tracking, failed calibration, a denied camera, a refused capability and a plain-browser
      controller are explained, not broken.
- [ ] Demo mode and `npm run verify-app -- shape-shift` play a whole game with no phone, using
      `fakeBody`.
- [ ] Scoring has unit tests: angle matching per mode, absent joints, hold time, tolerance edges.
- [ ] `npm test`, `typecheck`, `lint` and `tools/app-conformance` pass.

## Open risks

- Everything Phase 1 and 2's gates are open on is open here: standing full body (feet in frame at
  about 2 m), pose and outline together, heat over a few minutes, dim light, a second person, WebKit
  under the full preview, and the network path through us-east-1.
- **Vision on particular poses:** wrists near the head (Crown) and the torso's `root` in a side lean
  have not been checked. A pose whose joints Vision drops is unfair rather than hard; the run log's
  per-pose absent counts show it, and a pose can be cut from the library.
- **Phone tilt** beyond 10° fails calibration; a phone that slips during a game skews every angle.
  The run log shows a drop in quality across poses if that happens.
- The tolerances, hold time and pacing are chosen, not measured. The gate's logs are what tune them.

## Later (not in this spec)

Phase 4 (peer hosting #176, Bluetooth #177, two players, 3D); a running-rooms page like #187's, once
it can be shared; Sky Shot onto `QrCode`; per-player difficulty from past games; poses made by the
player; sound.
