# Mirror: the phone-to-desktop wireframe (Shape Shift, Phase 2)

**Kind:** an app task (a new `apps/mirror/`, built with `/new-app`) that declares the sensitive `body`
capability, so its PR goes from a non-`app/` branch and gets code-owner review (`scripts/pr-paths.mjs`).
Issue #179, Phase 2 only. Phase 3 (Shape Shift: calibration, scoring, poses) is not in this spec.
Builds on Phase 1 (`docs/specs/179-body-tracking.md`, `packages/native/README.md` "Body").

## Why

The owner's wireframe ask: a propped-up iPhone watches the player, and a desktop browser draws their
live skeleton and outline. Phase 1 gets the joints and outline from the camera to the phone's own
page. Mirror carries them through a game room to the desktop, draws them, and **measures how long a
movement takes from the phone's camera to the desktop's drawing**. Shape Shift (Phase 3) is then a
game on top of this pipe.

## Decisions the owner settled (don't reopen)

Everything in the Phase 1 spec: front camera, phone upright in portrait, **unmirrored** coordinates
(the page mirrors only when drawing), missing joints absent and never guessed, the biggest body
followed (`people` flags more), seated mode has no waist, degrading on purpose when the phone is hot,
no picture ever leaves the phone. From the issue: iPhone with DashyHQ only; full **and** upper body;
2D; **rooms first, no Bluetooth** (#177); Phase 3 is separate.

**Status of Phase 1:** merged and released (DashyHQ 1.2.0), but **its device gate has not been run**.
Nothing in this spec is measured on a phone. Every number below is **computed** from the formats, and
labelled so. Mirror is built and merged on `fakeBody` and the demo; the phone numbers come only from
the owner's pasted logs at the gate.

## Choices this spec makes (the owner may change them before code)

### The app

- **Slug `mirror`, name "Mirror"**, tagline "Your phone watches, your screen draws you.", category
  Games. Built with `/new-app` (`npm run new-app -- mirror`), so it has the template's sign-in,
  `<AccountMenu />`, `<BuildVersion />`, demo and tests.
- Manifest: `"modules": ["realtime", "gameServer"]`, `"native": ["body", "screen"]` (`screen` for
  keep awake and portrait lock on the phone), `"gameServer": { "maxRooms": 2, "maxPlayers": 3,
  "idleMinutes": 10, "maxHours": 1 }`. No `motion`, `camera` or `haptics`.
- **Who may use it: `private`**, roles `OWNER` (manages access and approvers) and `MEMBER`
  (`defaultRole`, uses it), the owner's Gmail in `owners`. People ask to join and the owner lets them
  in. Private rather than Whee's `public` because it streams a person's body, and it is a test bench,
  not a party game yet. `publicRoutes: ["/"]`: signed out, the landing page says what it is and shows
  the demo link; nothing else.
- **No app API data** beyond the template's (no tables, no telemetry rows). A run's summary goes on the
  room record as its `results` (below), which the platform keeps; the gate's numbers come from Copy.

### Roles and pairing (Whee's pattern, seats per device, #131)

- **Desktop = the display** (device `screen`, the host): signed in, it shows **Start**; Start creates
  the room (`usePrewarmRoom` on the title, as in Whee, so it's quick) and joins as `screen`, then shows
  a **QR code** (and a 4-character code under it, for typing) linking to
  `https://mirror.<domain>/#/phone/<roomId>`.
- **Phone = the controller** (device `phone`): scanning the QR in DashyHQ opens the phone page, which
  joins the same room as device `phone`. One person, two seats (`maxSeatsPerUser: 2`).
- **The room is the creator's.** The first seat to join owns the room; a seat from any other user is
  told "This is someone else's Mirror" (an event) and the server ignores its input and sends it no
  frames. So nobody can watch another person's body by guessing a code. The refused page gives its
  seat up (`room.leave()`).
- **One phone and one screen.** A second connection with the same device label takes the seat over,
  per the runtime: rescanning the QR with the phone just works, and opening the room in another
  desktop tab moves the screen there. The owner uses two seats; `maxPlayers: 3` leaves one spare, so
  a stranger who joins first (and is refused) can't block the owner's phone, since the server can't
  remove a seat itself. `maxSeatsPerUser: 2`.
- **What a plain browser in the phone seat sees** (Safari, or any page without `native.body`): the
  phone page still joins (so the desktop can say what's wrong), shows "Mirror needs the DashyHQ app on
  an iPhone. Open this link in DashyHQ" with a button that copies the link, and sends
  `{ status: 'unsupported' }`. The desktop shows "Your phone opened Mirror in a browser. Open the link
  in the DashyHQ app instead." An older DashyHQ (no `body`, `native.available` true) gets "Update
  DashyHQ (1.2.0 or newer)" on both screens. A desktop browser opening the phone link sees the same as
  Safari.
- **Controls live on the desktop.** With the full-screen preview the phone's page is hidden, so the
  desktop has every switch: Full body / Upper body, Outline on / off, Show skeleton / outline / both,
  Phone preview full / inset. Changing mode, outline or preview sends an event; the server relays it
  to the phone, which restarts `native.body.start` with the new options (the stream restarts, a
  second or so). Show is the desktop's own and changes live with no restart.
- **The phone page:** asks for the camera (`body.requestPermission`), then starts tracking with the
  room's settings as soon as it's live, with keep awake and portrait lock on. Under an inset preview
  it shows the room status, "Live · N ms", the mode, and Stop. Stop (the page's or the preview's)
  sends `{ status: 'stopped' }`; **Start again** is on the phone and the desktop (the desktop's asks
  the phone).

### Running rooms (added after the first release, on the owner's ask)

The owner hit "Too many games running" (`maxRooms: 2`). Two changes:

- **A room ends a minute after its desktop goes.** Closing the desktop tab didn't end a room: the
  phone kept sending frames, so it never went idle and held its place until `maxHours` (1 h). Now
  the server ends it `SCREEN_GONE_END_MS` (60 s) after the owner's screen seat is let go (the
  runtime lets a seat go 20 s after it drops), keeping the run's summary as its results. A screen
  that comes back in time keeps it going.
- **Running rooms** (`#/rooms`, for people who manage access, linked from Home and from the
  "Too many games" error): every open or starting room with its code, who started it and when,
  and who holds its seats, with **Close** (two steps; it ends the room for everyone). It uses the
  platform's `GET /rooms` and `POST /rooms/:id/end` (creator or access managers only). The seats'
  names need the room view to list them (a separate platform PR adds `seats`); until then the
  page shows how many seats are taken. Pre-warmed rooms aren't listed: `POST /rooms` retires the
  oldest one itself when the limit is reached.

### Full-screen preview switch: hidden (#189)

On the device, switching the phone to the full-screen preview froze DashyHQ: a black screen, and the
desktop stuck on "starting the camera" (#189, in Phase 1's native code). The desktop's "Phone
preview" switch is gone until that is fixed; the phone always uses `inset`. `opts.preview` stays
on the wire, so bringing the switch back is a one-line change.

### Preview

**Default `preview: 'inset'`** until the Phase 1 gate shows whether WebKit slows the page under the
full-screen preview (Phase 1 gate step 4; that spec says Phase 2 uses the inset if so). The desktop's
"Phone preview" switch lets the owner try full screen, and the rate panel shows the effect. If the
gate shows no slowdown, the default becomes `full` (better framing from a few metres) in a one-line
follow-up PR, on the owner's word.

### The wire

The phone's page receives `native.body` frames (Phase 1 format, up to 30/s) and sends **one input per
frame** to the room. The server keeps the newest frame and puts it in every `screen` seat's snapshot.

**Input** (`phone` → server, unreliable, ≤ 30/s, under the runtime's 60/s):

```ts
interface PhoneInput {
  s: number;        // the phone's frame sequence (restarts from 0 on a new stream)
  tc: number;       // capture time in server milliseconds (below), 1 decimal
  p: number;        // people (0: nobody)
  j: number[];      // 38 ints: x, y per joint in BODY_JOINTS order, 0-999; -1 for an absent joint
  o?: number[];     // outline: x, y per point, 0-999, at most 64 points (128 ints)
}
```

- **Quantised to 0-999**, which is the same precision as the protocol's 3 decimals (0.001 of 1280 px
  is about 1.3 px), so nothing is lost. The confidences are dropped: drawing needs only presence
  (the frame has already dropped joints under `minConfidence`).
- **The outline asks for 64 points** (`outlinePoints: 64`, the Phase 1 default) and is sent **every
  frame it comes with**. It already thins itself when hot (`DEGRADE`: every other frame at `fair`,
  off at `serious`); the desktop keeps the last outline for up to 100 ms, then hides it, so a
  `fair` phone doesn't flicker.
- The **server checks every input's shape** (types, `j` exactly 38 ints in -1..999, `o` an even
  length ≤ 128 in 0..999, `s` and `tc` finite) and drops anything else. Only the `phone` seat of the
  room's owner is listened to.
- **The phone's stats** (`onStats`, about once a second) go as a reliable **event**
  `{ stats: { ...BodyStats, page: framesToPagePerSecond } }`, relayed to the screen as an event, not
  in the snapshot.

**Snapshot** (server → each seat, every tick, unreliable). The `screen` seats get
`{ t, f?, ph }`: `t` the server time it was made, `f` the newest frame as it came in (`s`, `tc`, `p`,
`j`, `o`) plus `at` (when the server received it), and `ph` the phone's status (`none`, `starting`,
`live`, `stopped`, `unsupported`, `forbidden`, `failed`, `away`). The `phone` seat gets only
`{ t, ph, opts }` (the settings to run with).

**`tickHz: 60`**: a new frame waits at most one tick (16.7 ms, 8 ms on average) for a snapshot,
instead of 33 ms at 30. The cost is sending the same frame twice, which the desktop ignores by `s`.

**Bytes, computed** (not measured; every coordinate three digits, all 19 joints present, JSON as sent):

| Payload | Pose only | With 64-point outline | With 128 points (not allowed) |
| --- | --- | --- | --- |
| Input | ~190 B | ~710 B | ~1.2 KB |
| Screen snapshot | ~220 B | ~740 B | ~1.25 KB |

- Input: 30/s × 710 B ≈ **21 KB/s** up from the phone, well under the **4 KB** message limit and at
  half the **60/s** rate limit.
- Snapshot: 60/s × 740 B ≈ **44 KB/s** down to the desktop, under the runtime's **~1 KB** guidance
  for one snapshot (so one packet each). The phone's snapshot is under 100 B. The 64-point cap is
  what keeps a snapshot under 1 KB; a test holds the largest one under it.
- For comparison, Phase 1's raw frame with 64 points is ~1.9 KB, so the quantised form is about 2.6x
  smaller.

### Latency, camera to desktop drawing

`frame.ms` covers capture to the phone's page only. Mirror measures the whole path by putting the
phone and the desktop on **the room server's clock**.

1. **Clock offset per device.** Each page (phone and screen) sends a reliable event
   `{ ping: c }` (`c` its `performance.now()`), five times 200 ms apart on joining, then once a
   second. The server answers that seat at once with `{ pong: { c, s } }`, `s` = `room.elapsedMs`
   (a live clock, read when the event arrives). The page computes `rtt = now - c` and
   `offset = s + rtt / 2 - now`, and keeps the sample with the **smallest `rtt` from the last 30 s**
   (NTP's rule: the fastest exchange has the least room for asymmetry; 30 s keeps clock drift under
   a millisecond). Its **error bound is that `rtt / 2`**: the true offset lies within ± `rtt/2` of
   the estimate, whatever the asymmetry.
2. **Capture time on the server's clock.** When a frame reaches the phone's page, its capture time on
   the page's clock is `performance.now() - frame.ms` (`ms` runs from the camera's sample time to
   the app handing the frame over). The few ms the bridge then takes to reach the page's callback
   are not in `ms`, so the capture time comes out that much late and the latency reads that much
   low. The phone sends
   `tc = that + offsetPhone`.
3. **Drawn time on the server's clock.** The desktop draws on `requestAnimationFrame`. For each new
   frame (`s` not seen) it records `drawn = rafTime + offsetScreen` and
   **latency = `drawn - tc`**, with **error bound = `rtt_phone/2 + rtt_screen/2`** (the phone sends
   its current bound in its stats event).
4. **The parts**, from the same timestamps: on the phone (`frame.ms`, p50 from `onStats`), phone to
   server (`at - tc - ms`), server to desktop drawing (`drawn - at`). Shown as a bar so the slow part
   is obvious.

**What it covers:** from the camera's capture timestamp to the desktop's drawing call. It does
**not** include the camera's exposure before that timestamp, nor the desktop's compositor and the
monitor's scan-out after the drawing call (typically one or two refreshes; not measured). The spec
calls the number **"capture to draw"** everywhere it is shown, so nobody reads it as glass to glass.
An optional cross-check of the true glass-to-glass number is in the owner steps (a slow-motion video
of a hand and both screens).

**How it's shown and logged** (as in Whee's latency panel and shot telemetry):

- **Live on the desktop:** "Capture to draw: p50 N ms · p95 N ms (± bound)" over the last 10 s and
  since Start, the three parts, frames per second reaching the desktop (distinct `s`), the phone's
  page rate and `processed`/`tracked` per second, drops, Vision and phone latency p50/p95, thermal
  state, degrade level, whether the outline is on, the RTTs and `people`.
- **Run log, Copy:** since Start: elapsed time, mode/outline/preview changes, the thermal path with
  times, level changes, per-minute frames-to-desktop, `tracked` and latency p50/p95/max with its
  bound, and the app version (`app.info`, from the phone's stats event). Text for the issue: no phone
  name, no coordinates, no picture. Same shape as Gyro Gym's Body run log.
- **Room results** (on the room record when it ends): `{ v: 1, startedAt, seconds, mode, frames,
  latency: { p50, p95, max, bound }, rate: { desktop, page }, thermal: [[t, state]], levels: [[t,
  level]] }` from the desktop's run log (it sends `{ summary }` every 30 s and on Stop). No joints.

### Drawing (desktop)

- A canvas in a 9:16 portrait box (from `size`), centred and as tall as the window allows, on a dark
  background. **Mirrored for display** with `mirrored(frame)` after unpacking the ints, so the player's
  left hand is on the screen's left, like a mirror; a "Mirror" chip says so.
- **Show: Skeleton / Outline / Both**, switchable live (keys S, O, B too). Skeleton: `BODY_BONES`
  between present joints, joints as dots, a bone only when both ends are present. Outline: a closed,
  filled-and-stroked path. Upper body draws neck, shoulders, elbows, wrists and the face; full body
  draws all.
- **Lost tracking fades, never guesses.** When a frame is not `isTracked(frame, mode)`, or `p` is 0,
  the drawing fades to a quarter over 300 ms and the box says "Can't see you" (with the mode's
  framing hint: "Sit back until both hands show" / "Step back until your feet show"). When no new
  frame has come for 500 ms: the drawing fades and it says "No frames from the phone" (with `ph`).
  `p > 1` shows "N people: following the biggest".
- Interpolation: none. It draws the newest frame as it is (smoothing would add latency and hide what
  the pipe does).

### Errors, explained (desktop and phone)

| What | Phone says | Desktop says |
| --- | --- | --- |
| A browser, not the app | "Open this link in the DashyHQ app" | "Your phone opened Mirror in a browser…" |
| An older DashyHQ | "Update DashyHQ (1.2.0 or newer)" | the same |
| Camera access off | "Turn on Camera for DashyHQ in Settings, then Start again" | "Camera access is off on the phone…" |
| `body` refused (`forbidden`) | "DashyHQ didn't let Mirror track you" | the same |
| Stop pressed (`cancelled`) | "Stopped. Start again when you are ready." | "Stopped from the phone" + Start again |
| Camera busy (`failed`) | "The camera is in use" + the message | the same |
| Phone backgrounded (`paused`) | (not visible) | "The phone is paused (DashyHQ is in the background)" |
| Phone seat dropped | (reconnects) | "Phone disconnected: reconnecting…" (20 s grace), then "Scan again" with the QR |
| Someone else's room | "This is someone else's Mirror" | (not shown) |

### Demo mode and tests

- **Demo:** one page, as Whee's demo is: the desktop view on the left and a pretend iPhone on the
  right, the same persona with two seats (`screen` and `phone`), the room running in the page
  (`game` in `demoOptions()`). The phone is `fakeBody({ wobble: true })` through `installFakeNative`
  (with `fakeGameKit()` for keep awake): number keys pick the poses (`tPose`, `armsUp`, `wave`,
  `seated`, `seatedWristDrop`, `nobody`), drag moves the body, a Heat control steps the thermal
  state, and Deny / Stop buttons try those errors. Latency in the demo is real (in-page room, a few
  ms) and labelled "Demo". `#/autoplay` starts the pairing on its own, so `verify-app` screenshots
  show a moving wireframe. **Synthetic poses only; no recording of a real person goes in git.**
- **Tests** (Vitest):
  - `game/` with `playGame`: pairing (screen and phone seats of one person; a second phone takes the
    seat over; a third user is refused and gets no frames); input validation (bad shapes, out of
    range, too long, from a screen seat: dropped); the snapshot carries the newest frame and `at`;
    `ph` through each status; mode/outline/preview events relayed to the phone; ping/pong; results
    on end.
  - `wire.ts`: pack and unpack round-trip against `fakeBody` frames (every pose; absent joints stay
    absent); **the largest input (19 joints, 64 points) is under 4 KB and the largest screen
    snapshot under 1 KB**; 128 points are refused.
  - `clock.ts`: offset from ping samples with a simulated asymmetric path: the min-RTT pick, the
    30 s window, the estimate within its bound; latency and its parts from fixed timestamps;
    nearest-rank p50/p95.
  - The desktop: draws with the fake, mirrored (the player's left wrist on the left); Show switches
    live; fades on `nobody`, on `seatedWristDrop`'s missing wrist and on a stale frame; shows stats,
    degrade and `people`; each error row above; Copy's text.
  - The phone page: in the app (fake) it starts with the room's settings and sends packed frames and
    stats; restarts on a settings event; each error is explained and reported; in a plain browser it
    explains and sends `unsupported`.
  - `npm run verify-app -- mirror` passes with no phone (conformance, tests, demo screenshots).

## What changes

One app PR, `apps/mirror/` only (plus nothing elsewhere: no SDK change is expected; if one turns up,
the work stops for a separate platform PR first):

- `app.manifest.json`, `BRIEF.md`, the template's `api/` (no routes of its own beyond the template's)
- `game/protocol.ts` (the types above), `game/wire.ts` (pack/unpack), `game/clock.ts` (offset,
  latency, percentiles), `game/server.ts` (`defineGame`: seats, ownership, validation, relay,
  snapshot, results)
- `web/src/`: `App.tsx` (title, Start, routes `#/` and `#/phone/<roomId>`), `Screen.tsx` (QR, canvas,
  controls, stats, run log), `Phone.tsx`, `draw.ts`, `log.ts`, `qr.ts` (Whee's QR encoder, copied:
  apps can't import each other), the demo page and `demo/setup.ts`
- tests as above

Since #179 Phase 3 (`docs/specs/179-shape-shift.md`, Merge plan step 5), the wire, the clock, the
drawing, the stage, the run log, the room's pairing (`PhoneLink`) and the phone's tracking loop
(`useBodyPhone`) live in `@stacks/body-room`, and the QR code is `QrCode` from `@stacks/web`. Mirror
keeps its protocol (snapshots, the desktop's controls), its room's settings and results, and its pages.

## Merge plan

1. **Spec PR** (this file and `docs/specs/README.md`'s Shape Shift table). **The owner reviews and
   approves before any code.** Docs only; wait for Deploy.
2. **App PR: Mirror** (`apps/mirror/`), from a non-`app/` branch because it adds the sensitive `body`
   entry, so it gets `@dashnash`'s code-owner review. `Part of #179` (never `closes`). Merged by the
   merge train once the owner approves its head and `check` is green; wait for Deploy (staging and
   production smoke checks). Safe on its own: a new app, nothing else changes. Safe before a phone has
   1.2.0: older apps get "Update DashyHQ".
3. **Owner step:** the Mirror device gate below, on the owner's iPhone with DashyHQ Test 1.2.0 and a
   desktop browser. The numbered steps are posted on #179 after step 2.

Phase 1's gate and Mirror's are independent: either can run first. If Phase 1's gate shows the
full-screen preview slows the page, Mirror keeps the inset default; if not, a one-line PR makes
`full` the default on the owner's word.

## Owner steps

- Review this spec: the slug and name, `private` with Owner/Member, the inset default, `tickHz: 60`,
  the 64-point cap, and calling the number "capture to draw".
- After step 2, the gate (about 15 minutes; the exact numbered steps are posted on the issue then):
  1. On the desktop, open Mirror (staging), sign in, Start. Scan the QR with the iPhone's camera and
     open it in **DashyHQ Test**. Allow the camera.
  2. Prop the phone upright in portrait near the screen, off charge. **Seated, upper body, outline on**,
     for 2 minutes: skeleton, outline and both draw live on the desktop, mirrored. Copy the run log.
  3. **Standing, full body, outline on**, for 2 minutes. Copy the run log.
  4. Step out of view, then back: "Can't see you" and the fade, no guessed limbs.
  5. Press Stop on the phone; switch DashyHQ to the background and back; turn Camera off for DashyHQ
     Test in Settings and Start: each is explained on both screens. Turn it back on.
  6. Open the QR link in Safari instead: both screens explain it.
  7. Optional cross-check: film a hand clap with a slow-motion camera (another phone) showing both
     the player and the desktop screen, and post the frames between the clap and its drawing.
  8. Paste both run logs and a yes/no per check.

## How to check the work

- `npm test`, `npm run typecheck`, `npm run lint`; `tools/app-conformance`; `npm run verify-app --
  mirror`; `cd infra && npx cdk synth -c env=staging -c app=mirror` (the game bundles).
- The gate passes when, from the owner's pasted logs: skeleton and outline draw live on the desktop,
  seated and standing; the capture-to-draw latency p50/p95 with its bound and the frames per second
  reaching the desktop are posted; and the errors in step 5 and 6 are explained, not broken. This
  spec sets no latency target: the first numbers are the baseline Phase 3 designs against.

## Acceptance (Phase 2)

- [ ] This spec is merged, with the owner's choices recorded.
- [ ] Gate (owner, real iPhone + desktop browser): skeleton and outline drawn live on the desktop,
      seated and standing; the measured capture-to-draw latency (p50/p95, with its bound) and the rate
      are posted from the owner's pasted log.
- [ ] Losing tracking, a denied camera, a refused capability and a plain-browser controller are
      explained, not broken.
- [ ] Demo mode and `npm run verify-app -- mirror` work with no phone, using `fakeBody`.
- [ ] `npm test`, `typecheck`, `lint` and `tools/app-conformance` pass.

## Open risks

- Everything Phase 1's gate is open on (standing full body, pose with outline, heat, dim light, a
  second person, older phones, WebKit under the full preview) is open here too.
- The room's server is in us-east-1, so both devices' paths go there and back even when they sit side
  by side. The RTTs (and so the latency and its bound) depend on the owner's network; if the bound is
  too wide to be useful, a later change could measure the phone-to-desktop clock directly.
- `werift` runs DTLS/SCTP in JavaScript; 60 snapshots a second of ~740 B to one screen is
  within what its README calls fine, but it has not been measured with this load.

## Later (not in this spec)

Phase 3 (Shape Shift: calibration, scoring, poses); smoothing or prediction on the desktop; several
players; peer-to-peer or Bluetooth paths (#176, #177); landscape propping; the back camera.
