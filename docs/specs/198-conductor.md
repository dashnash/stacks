# Conductor: arms steer particles and music

**Kind:** an app task (a new `apps/conductor/`, built with `/new-app`) that declares the sensitive
`body` capability. Its PR therefore goes from a non-`app/` branch and gets code-owner review
(`scripts/pr-paths.mjs`). Before it comes one small platform PR in `@stacks/body-room`: a run log
copy that can't lose the numbers (#196). Issue #198, Phases 1 and 2. Phase 3 is the owner's device
gate. The spec builds on `native.body` (`docs/specs/179-body-tracking.md`,
`packages/native/README.md` "Body") and `@stacks/body-room` (`packages/body-room/README.md`,
`docs/specs/179-shape-shift.md` "Reuse, not copy"). Two conductors, Bluetooth (#177) and shared
recordings are not in this spec.

## Why

The owner's goal is a camera experience where **continuous, expressive movement becomes sight and
sound**. A propped-up iPhone watches the player, and the player's arms shape and steer a particle
orchestra on the desktop screen. Nothing can be failed: there is no score and no losing, and every
movement sounds musical. Shape Shift tests matching set poses. Conductor is the test bench for
continuous control and for audio. It is the first app that uses Web Audio.

## Decisions the owner settled (don't reopen)

From #179, for every body app: front camera; the phone upright in portrait; **unmirrored**
coordinates (pages mirror only when drawing); absent joints are never guessed; the biggest body is
followed; seated mode has no waist; the phone degrades on purpose when it is hot; **no picture ever
leaves the phone**; Mirror's wire format and room ownership (the room is its creator's).

From #198: iPhone with DashyHQ only. **Standing and seated**: upper body (wrists, elbows, shoulders)
is enough, and standing adds sway. Hands are the batons. Gestures, not poses. **No failure state**:
lost tracking fades the music gently and never cuts it to silence with an error. Hands off the
phone after setup. Audio is **synthesised in the browser** (no samples, no licensed audio) and
starts from a click on the desktop. The app is built on `@stacks/body-room`, with a demo driven by
`fakeBody` clips and a `RunLog` that reports gesture-to-sound and gesture-to-screen latency.

**What is measured so far:** only Phase 0's numbers (iPhone 14 Pro, seated, 60 s): 30 frames/s
processed, 20.4/s tracked, **p95 59.2 ms from capture to the phone's result** (`179-body-tracking.md`).
The Mirror gate has not been run. The Shape Shift gate passed "visually", but its run log couldn't be
copied (#196), so no number from it exists. Every other number below is **chosen** (a default the
gate can tune) or **computed**, and is labelled so. Browser behaviour is cited. Anything not
confirmed on the cited page is marked **unverified**.

## Choices this spec makes (the owner may change them before code)

### The app

- **Slug `conductor`, name "Conductor"**, tagline "Your arms steer the music." Category Games
  (as Shape Shift and Mirror). Built with `/new-app`, so it has the template's sign-in,
  `<AccountMenu />`, `<BuildVersion />`, demo and tests.
- Manifest as Shape Shift's: `"modules": ["realtime", "gameServer"]`, `"native": ["body",
  "screen"]`, `"gameServer": { "maxRooms": 2, "maxPlayers": 3, "idleMinutes": 10, "maxHours": 1 }`.
- **Who may play (question 7): `private`**, roles `OWNER` (manages access and approvers) and
  `MEMBER` (`defaultRole`, plays), with the owner's Gmail in `owners`. It is private for the same
  reasons as Mirror and Shape Shift: it streams a person's body, and it is a test bench.
  `publicRoutes: ["/"]`: signed out, the landing page says what it is, gives the safety note and
  links to the demo.
- **The room is its creator's** (`PhoneLink`): one `screen` and one `phone` seat, `maxSeatsPerUser:
  2`; anyone else's seat is told "This is someone else's Conductor" and gets nothing. The room ends
  60 s after its desktop goes (`SCREEN_GONE_END_MS`).
- No app API data beyond the template's. A session's summary goes on the room record as its
  `results` (Telemetry, below).

### What runs where (question 4)

**The room relays frames, and the desktop does everything else.** The room is `PhoneLink` plus a
few lines. It keeps the newest frame, the phone's status and stats, the state the desktop reports
(to show on the phone page), and the results. The desktop turns each frame into signals, gestures,
particles and sound.

Why not derive gestures in the room, as Shape Shift scores there:

- **Latency.** Sound must follow the arm as closely as possible. Every frame already reaches the
  desktop through the room. If the room derived a gesture, the desktop would act on it a snapshot
  tick later at best (up to 17 ms at `tickHz: 60`). A desktop control that changed the state would
  cost a round trip as well. Deriving on the desktop adds nothing.
- **Nothing to judge.** Shape Shift's room scores by capture time so that the network can't move a
  verdict. Conductor has no verdicts. A sweep detected a frame late costs nothing.
- **One place for the music state.** The desktop owns the state (`ready`, `playing`, `rest`,
  `paused`), the piece and the section. It reports them to the room (`{ conduct }`, below), and the
  room puts them in the phone's snapshot.

The signal, gesture and music code is pure TypeScript in `game/` (no DOM, no Web Audio). The desktop
and the tests run the same functions on frames.

### Signals from joints (question 1)

All signals come from the frame **as sent** (unmirrored: `leftWrist` is the player's own left hand),
in pixels (`x × 720`, `y × 1280`). They are measured in **body units**, so that size and distance
don't matter:

- **Body unit `u`**: the shoulder width (left shoulder to right shoulder), smoothed slowly
  (exponential, time constant 2 s), held while a shoulder is missing, and clamped to 40-400 px.
- **Origin**: the midpoint of the shoulders. Up is positive.
- **Seen**: both shoulders present and `people ≥ 1`. This is deliberately **not** `isTracked`:
  seated, arms down in the lap take both wrists out of the picture, and that is a rest, not lost
  tracking (`isTracked` needs 5 of 6 upper-body joints).
- **Per wrist** (left `L`, right `R`): `x` and `h`, the position relative to the origin in body
  units, and `v`, the speed in body units per second.
- **Spread** `s`: `|xL − xR|`, in body units. Arms resting in front give about 1; a T gives about 4.5
  (computed from typical proportions; the arm span is about 4.4 shoulder widths, unverified).
- **Sway** (standing only, `full` mode): the horizontal speed of `root` (the hips' midpoint),
  smoothed over 1 s.

**Speed comes from capture times** (`tc`), not arrival times, so network jitter doesn't show up as
movement. The speed is taken from the smoothed positions.

**Smoothing: a 1€ filter per coordinate** (Casiez, Roussel and Vogel, CHI 2012). This is an adaptive
low-pass filter: it smooths heavily when the hand is slow (no jitter in a sustained note) and lightly
when it is fast (little lag in a sweep). Defaults chosen here: `minCutoff` 1.5 Hz, `beta` 0.3 (per
body unit per second), `dCutoff` 1 Hz. These are tuned in the PR against synthetic jitter: at 3 u/s
(a brisk arm), the filter's lag should be under 25 ms, and at rest the jitter should be under 0.02 u.
The filter runs on capture time, so it is correct at 15/s (critical heat) as well as at 30/s.

**Missing joints** (Phase 0 saw a wrist missing in about 1 frame in 3 when seated close):

| A wrist is missing for | The signal | Its voice and particles |
| --- | --- | --- |
| up to 150 ms (about 4 frames at 30/s) | held at its last smoothed value; speed decays to 0 | unchanged (bridges one-in-three drops) |
| more than 150 ms | held, marked absent | the voice fades (time constant 400 ms); the hand's attractor weakens to nothing over 1 s; the hand isn't drawn |
| back | the filter restarts at the new position (no glide from the old one) | fades back in (time constant 100 ms) |

Holding a value only keeps the sound steady. A missing joint is never drawn and never invented.

### The mapping (question 1)

Every parameter mapping is in this one table. The ranges and curves are **chosen** defaults. "Voice
L/R" are the hands' voices (Sound design, below). The screen is mirrored: the player's left hand is
on the screen's left. **Lower notes are on the left, as on a piano.**

| Signal | Range (body units) | Visual | Sound | Smoothing |
| --- | --- | --- | --- | --- |
| Wrist position `x`, `h` | `x` −2.5…2.5 to the screen's width (mirrored); `h` −1.8…2.0 to its height | the hand's **attractor** (particles pull toward it and swirl around it) | the voice's stereo pan, from `x` (−0.8…0.8) | 1€ filter |
| Wrist height `h` | −1.5…1.6 → 0…1 | particle **hue** along the piece's palette (low warm, high cool) | voice **pitch**: L picks among the section chord's tones over 2 octaves (6 steps), R picks among the piece's pentatonic scale over 2 octaves, less any note a semitone from the chord (8-11 steps), with hysteresis; plus the voice's **brightness** (low-pass 400 Hz…6 kHz, exponential) | 1€; a note changes only when `h` is 0.3 of a step past the boundary |
| Wrist speed `v` | 0.2…4 u/s → 0…1, curve `√` | the **emission rate** at the hand (0…300 particles/s) and the swirl strength | voice **loudness** −36 dB…−6 dB (quiet when slow, never off while seen; see Hold still) | from the filtered positions; gain ramps with `setTargetAtTime`, time constant 20 ms |
| Spread `s` | 1…4.5 | the **width** of the particle field around the hands | **more voices**: R adds a scale step a third above at `s` > 2, and a sixth above at `s` > 3.2 (each fades in over 150 ms) | 1€ (on `x`) |
| Both hands: mean height | −1.5…1.6 → 0…1 | particle glow (size × 1…1.6) | the bed's low-pass 300 Hz…2.5 kHz | gain and filter time constant 80 ms |
| Overall energy `vL + vR` | 0…6 u/s → 0…1 | particle speed | the pulse's **density**: 0, 1 or 2 plucks per beat (thresholds 0.25 and 0.6, with 0.05 of hysteresis) | the mean over 1 s |
| Sway (standing only) | 0…1.5 u/s → 0…1 | a **hue shift** of the whole palette, up to 40° | **stereo width** of the bed and the reverb send (+0…6 dB) | the mean over 1 s |
| **Gesture: begin** | both `h` > 0.9 (hands above the head) for **1 s** | the field blooms from both hands | the piece starts: the bed fades in over 1.5 s | in `ready` or `rest` only |
| **Gesture: crescendo** | both `h` > 0.9 and both hands rising, or held up, while playing | particles burst outward; glow × 1.6 | master gain up to +6 dB, and the reverb send up 3 dB (up over 2 s, back over 3 s) | ramps, time constant 0.7 s |
| **Gesture: sweep** | one wrist moves more than 2 u sideways within 500 ms, peak speed > 4 u/s, and mostly sideways (`|dx|` > 2·`|dh|`); then 2 s before another | a colour wave crosses the screen in the sweep's direction | the **next section** (the next chord): the bed crossfades over 400 ms, and L glides to the new chord's nearest tone | (a mistaken sweep only changes the chord: nothing fails) |
| **Gesture: hold still** | both wrists seen, `v` < 0.15 u/s for **1.2 s**, either hand `h` > −0.5, and not both hands up (that is the crescendo, which a sustain would undo) | particles slow and hang in place | **sustain**: both voices hold their notes at their last loudness, then fade 12 dB over 8 s; moving again releases them | gain time constant 2.5 s |
| **Gesture: rest** | both wrists below `h` −1.2, or absent while the shoulders are seen, for **1 s** while playing | the field settles into a slow cloud | voices fade out (time constant 0.5 s); the bed and pulse go on quietly (−12 dB) | begin (both hands up for 1 s) plays again |
| **Gesture: next piece** | in `ready` or `rest`: the right hand alone above the head (`hR` > 0.9, `hL` < 0) for **1.5 s** | the palette changes | the next piece (Pieces, below); it starts in `rest` | |

The thresholds for when a gesture counts are deliberately loose. A gesture triggered by accident only
changes the colour and the chord, which is never wrong. The run log counts every gesture so that the
gate can tune them.

### Sound design (question 2)

**Everything is synthesised with Web Audio nodes.** There are no samples and no audio files. The
reverb's impulse response is generated as decaying noise when the page starts.

**The graph** (about 30 nodes, all created once and reused, except the plucks):

```
voice L: osc (triangle) + osc (sine, an octave up, −12 dB) → low-pass → gain → pan ┐
voice R: the same, plus two harmony oscillators (gain 0 until the spread adds them) ┤
bed: the section chord's three tones × 2 oscillators (sawtooth, ±7 cents) → low-pass → gain ┤→ master gain → compressor (limiter) → destination
pulse: one short pluck per note (osc + envelope: 5 ms attack, 300 ms decay) → gain ┤          ↑
every voice → reverb send (ConvolverNode, 2.5 s generated impulse) ──────────────────┘
```

- **Can't play wrong (scale and quantisation).** Each piece has a key, a major or minor pentatonic
  scale, and a 4-chord progression, with one chord per section. Voice L only plays the current
  chord's tones (root, third, fifth over two octaves), so it is always consonant. Voice R plays the
  key's pentatonic scale **less any note a semitone from a tone of the current chord** (computed:
  that drops at most one note per octave, for example E over F and C over G in Dawn), so no note it
  plays clashes with the chord. A test checks every piece and section. Pitch snaps to the scale, with hysteresis so that a hand on
  a boundary doesn't flutter, and glides between notes with `setTargetAtTime` (time constant 25 ms).
- **Time quantisation only where it costs no latency.** The hands' voices respond on every frame,
  with no grid. Only the pulse is on a grid: eighth notes at the piece's tempo, scheduled 100 ms
  ahead on the audio clock with a lookahead timer (the usual Web Audio scheduling pattern). The hands
  change the pulse's density, so its delay doesn't affect how the hands feel.
- **Never silent while seen, never abrupt.** The bed sounds whenever a piece is running. Rest and
  lost tracking fade rather than cut (Lost tracking, below).
- **Hearing safety.** A `DynamicsCompressorNode` acts as a limiter on the master (threshold −6 dB,
  ratio 12, knee 0). The master volume starts at 70% and has a slider on the desktop. **M** mutes.
  The crescendo is at most +6 dB, ramped over 2 s. No sound changes by more than 12 dB in under
  100 ms, except when a pluck starts.

**Pieces** (chosen; each is a key, a tempo, a progression and a palette; the PR may tune the voicing):

| Piece | Scale (voice R) | Tempo | Sections (chords) | Palette |
| --- | --- | --- | --- | --- |
| Dawn | C major pentatonic (C D E G A) | 72 bpm | C, Am, F, G | amber → rose |
| Tide | A minor pentatonic (A C D E G) | 84 bpm | Am, F, C, G | deep blue → teal |
| Embers | D minor pentatonic (D F G A C) | 60 bpm | Dm, B♭, F, C | red → violet |

After the last section, a sweep goes back to the first. The next-piece gesture and the desktop's
Next piece go from Dawn to Tide to Embers and back to Dawn.

**Starting the sound (the browser's autoplay rule).** Browsers don't let a page make sound until the
person has interacted with it:

- MDN's autoplay guide says Web Audio playback started without user input "is subject to autoplay
  rules" ([MDN, Autoplay guide][mdn-autoplay]). Firefox blocks Web Audio by default, and "audio
  contexts are only able to play on pages once there has been Sticky activation" (same page).
- Chrome: "If an AudioContext is created before the document receives a user gesture, it will be
  created in the 'suspended' state", and "you will need to call `resume()` after the user gesture"
  ([Chrome, Autoplay policy][chrome-autoplay]).
- WebKit: MDN notes that in **iOS** Safari a context's state can become `interrupted` and need to be
  resumed ([MDN, `BaseAudioContext.state`][mdn-state]). Desktop Safari's exact rule is
  **unverified** (WebKit's policy post was not read). The design doesn't depend on it, because it
  always starts the sound from a click.

So: the desktop creates **one `AudioContext` inside the click handler of Start** (`latencyHint:
'interactive'`, MDN: "the lowest possible latency that doesn't cause glitches in the audio", and
the default; [MDN, `AudioContext()`][mdn-ctor]), and calls `resume()` in the same handler. If
`state` isn't `running` afterwards, or later becomes `suspended` or `interrupted` (a device change,
or Safari), the particles carry on and a **Turn on sound** button says "The browser paused the sound:
click to turn it back on". **The phone never plays sound**, so its autoplay rules don't matter. The
demo makes no sound until its own Turn on sound is clicked, and `#/autoplay` (the screenshots) runs
without an `AudioContext`.

### Latency (question 3)

There are two latencies, both measured continuously, live on the desktop and in the run log:

- **Gesture to screen** = capture to draw, as Mirror and Shape Shift measure it (`Stage`,
  `latencyParts`: on the phone, to the server, to the draw, with the clock's ± bound).
- **Gesture to sound** = from capture to the moment the change is audible:
  `(scheduled − tc) + τ + baseLatency + outputLatency`. Here `scheduled` is when the desktop calls
  `setTargetAtTime` for the frame, on the server's clock (`ClockSync.toServer`). `τ` is the ramp's
  time constant (20 ms for loudness, which reaches 63% after one time constant: [MDN,
  `setTargetAtTime`][mdn-target]). `baseLatency` is "the number of seconds of processing latency
  incurred by the AudioContext passing an audio buffer from the AudioDestinationNode" ([MDN][mdn-base]).
  `outputLatency` is the time from the browser handing audio to the system to the device playing it
  ([MDN][mdn-output]). MDN marks `outputLatency` as **Baseline 2025, newly available**, so an older
  browser may not have it (which browsers is **unverified**). When it is missing, the log says
  "output latency not reported: the figure leaves out the sound device", and the sum leaves it out.
  Bluetooth headphones can add a lot here, so the gate uses the laptop's speakers or wired output.
- The **smoothing lag** (the 1€ filter's) is logged separately, as p50/p95 of `1 / (2π · cutoff)` at
  each frame, because it depends on how fast the hand moves rather than on the devices.

Audio is driven **when a snapshot arrives** (`onState`), not at the next animation frame, so it
doesn't wait up to 17 ms for a paint. Drawing stays on `requestAnimationFrame`.

**How much lag is acceptable.** Conducting gestures are continuous, and the sounds they shape
(loudness, brightness, pitch glides, the pulse's density) aren't percussive hits that have to land on
a beat. That is the reason for this design: tight instrument latency is out of reach anyway, because
the camera alone takes about 59 ms at p95 before the network. The targets, **chosen and not
measured**, are:

| | Target p95 | The desktop warns at p95 over |
| --- | --- | --- |
| Gesture to screen | 200 ms | 250 ms (Shape Shift's assumed budget) |
| Gesture to sound | 200 ms | 250 ms |

The estimate is computed, not measured: about 59 ms on the phone (Phase 0), two network legs through
us-east-1 (not yet measured), up to 17 ms for the snapshot tick, up to 17 ms for the paint (screen
only), 20 ms of ramp, and the context's `baseLatency` + `outputLatency` (not yet measured on the
owner's laptop). The gate posts the real p50/p95 of each. If p95 is over 250 ms, the follow-up
options (for the owner) are a lower snapshot tick delay, a peer path (#176), or leaning harder on
pre-scheduled sound. Live check: when the last 10 s of either p95 is over 250 ms, the desktop shows
"Lag p95 N ms" and the run log notes it.

### Particles and performance (question 5)

- **Canvas 2D**, no new dependency. Particles live in typed arrays (position, velocity, age, hue).
  Each is drawn as a prerendered glow sprite with `globalCompositeOperation = 'lighter'`. The
  simulation is a fixed step on the animation frame: each hand attracts and swirls (stronger when
  faster), with a little drag and curl noise so the field is never still. Particles are emitted at
  the hands, and the oldest are reused.
- **The count adapts to the machine.** It starts at 1,500 (chosen). The page tracks the frame time:
  when the p95 over 2 s is above 20 ms, the count halves (to no fewer than 400). When it is under 12
  ms for 5 s, the count grows by a quarter (to no more than 4,000). Every change goes in the run log.
  This keeps the frame rate up on whatever laptop the owner uses. Nobody has measured what a laptop
  sustains.
- **Measured in the app PR (dev machine, Chrome, the demo):** the frame time p50/p95 at 500, 1,500
  and 4,000 particles, and the page's CPU from Chrome's task manager. These are posted on the PR as
  dev-machine numbers, not as the owner's laptop.
- **Audio is cheap** by comparison: a fixed graph of about 30 nodes, plus a pluck node every eighth
  note at most, all on the browser's audio thread. The heaviest is the convolver (2.5 s stereo
  impulse), and its cost is **unverified**. Parameter changes go once per incoming frame (≤ 30/s), not
  per animation frame.
- If the tab is hidden, the browser may stop animation frames. The sound carries on from the last
  frame and fades as tracking goes stale (below).

### Hands off the phone

After the phone is propped, it is never touched. Every action is either a gesture or done on the
desktop.

| Action | With the body | On the desktop |
| --- | --- | --- |
| Start the sound | (none: a browser needs a click) | **Start** (creates the room and the `AudioContext`) |
| Begin a piece | Both hands above the head for 1 s | Begin (or Space) |
| Next section | A sweep | → |
| Rest | Arms down for 1 s (seated: hands in the lap) | Rest (or Space while playing) |
| Next piece | In rest: the right hand alone up for 1.5 s | Next piece (N) |
| Pause | Step out of view (Lost tracking, below) | (Rest does the same with the music held) |
| End | Stay out of view for 60 s | End |
| Mode, outline, preview, figure, volume, mute | (none) | the switches; M mutes, F toggles the figure |

The phone page's `prompt`: "Raise both hands to begin. Step out of view to pause."

### Lost tracking: a gentle fade, never an error

"Lost" means not **seen** (both shoulders, `people ≥ 1`), or no new frame for `STALE_MS`.

| Lost for | Music | Screen |
| --- | --- | --- |
| < 150 ms | unchanged | unchanged |
| 150 ms - 3 s | the hands' voices fade (time constant 400 ms); the bed and pulse go on | the figure fades (Mirror's fade); the particles drift; nothing is said for the first second, then "Can't see you" |
| 3 s | state `paused`: the pulse stops; the bed fades to −30 dB over 6 s and **stays there** as a soft drone | "The music is waiting: step back into view" with the mode's framing line |
| back in view | the bed comes back up over 1.5 s, then `rest` (begin plays again) | "Welcome back: raise both hands" |
| 60 s while paused | the drone fades out over 4 s; state `ready`; the session's results are sent | "Raise both hands to begin" |

The phone stopping (Stop, the background, the seat dropping) pauses the same way, and the desktop says
why (body-room's `screenSays`).

### Display

- **Desktop:** a full-window canvas of particles, in the piece's palette on a near-black ground. Over
  it, mirrored, is a soft trace of the player's arms (shoulders, elbows, wrists, as glowing lines at
  20% opacity; **F** turns it off). In a corner is a small 9:16 box with Mirror's wireframe
  (`drawFigure`; skeleton, outline or both). Top left: the piece, section N of 4, and the state.
  Top right: `<AccountMenu />`. A drawer has the controls and the phone's stats as in Mirror
  (frames to the desktop and to the phone's page, `tracked`, Vision p50/p95, thermal, degrade level,
  outline, `people`). It also shows the two latencies (p50/p95 with their bound and parts), the audio
  context's sample rate, `baseLatency` and `outputLatency`, the particle count and the frame rate.
- **Phone page** (seen with the inset preview): the state in large type ("Raise both hands",
  "Dawn · 2/4", "Rest", "Paused") and "Tracking" or "Can't see you". **The preview defaults to
  `inset`**, as in Mirror and Shape Shift.
- **Framing:** standing, about 2-2.5 m away, feet in view (as Shape Shift). Seated, far enough that
  **raised hands stay in the picture**, estimated at 1.5-2 m (not measured). Before the first begin,
  the desktop names what's wrong: "Your hands leave the picture when raised: sit back" when a raised
  wrist is within 3% of the top edge or missing while its elbow is up. `people > 1` adds "N people in
  view: the biggest is followed".

### Recording (question 6): not in this issue

No performance is kept, not even the joint stream. The room's results hold numbers only (Telemetry).
A recorded joint stream would be a new kind of personal data with new storage and a new consent
question, and the issue lists shared recordings as later. If the owner wants replay later, the place
for it is a separate spec: the joint stream only, kept in the app's own storage, opt-in per
performance, and deletable.

### Telemetry

As in Mirror and Shape Shift: live on the desktop, logged, and copied for the issue.

- **Run log** (`RunLog`, title "Conductor run log (#198)", plus the app's lines): the app version, mode,
  and the browser's audio facts (sample rate, `baseLatency`, `outputLatency` or "not reported", and
  context state changes). Then **gesture to screen** and **gesture to sound**: p50/p95/max with the
  bound, overall and per minute. Then the smoothing lag p50/p95; how often each wrist was present
  (overall, and the longest gap); gestures by kind with the time of each; pieces and sections played;
  rests and pauses with their cause and length; particle count changes and the frame time p50/p95;
  the lag check going over 250 ms and back; and Mirror's telemetry (rate to the desktop and to the
  phone's page, per-minute `tracked`, thermal path, degrade levels). **No coordinates, no body
  measurements, no phone name, no picture, no audio.**
- **Copy** uses #196's fix (Merge plan step 2). If the clipboard refuses, the text is shown, selected,
  so it can be copied by hand. The numbers can't be lost the way Shape Shift's were.
- **Room results** (sent by the desktop every 30 s and at the end; the room checks every field, as
  Shape Shift's `validSummary`): `{ v: 1, startedAt, sessions: [{ mode, seconds, pieces, sections,
  gestures: { begin, sweep, crescendo, sustain, rest, next }, pauses }], sound: { p50, p95, max,
  base, output }, particles: { min, max }, telemetry }`, where `telemetry` is the `RunSummary` (which
  carries the screen latency). No joints, no positions, no measurements.

### Safety

- **On the desktop before the QR code** (and on the landing page): "Clear about 2 m around you and
  keep away from walls and lamps when you raise your arms. Put the phone on something steady where it
  can't fall. Start with the volume low." Pressing **Start** goes past it.
- No gesture needs a jump or a step. The only brisk one is the sweep, and it is small: one arm
  sideways by about two shoulder widths in half a second. Missing a sweep costs nothing.
- The limiter and the volume rules above. Stopping is always walking away, and the music fades rather
  than ending abruptly.

### The wire (additions to body-room's)

The phone's input, stats, statuses and ping are exactly body-room's. New:

- **From the desktop:** `{ conduct: { st, piece, sec } }` when the state changes (`st`: `ready`,
  `playing`, `rest`, `paused`), and `{ results }` (above). Both are checked field by field, and only
  the owner's `screen` seat is heard.
- **Phone snapshot** gets `g: { st, piece, sec }`: under 40 B (computed).
- **Screen snapshot** is Mirror's (`ph`, `f`, `msg`, `opts`, `run`) and nothing more, so it stays at
  Mirror's computed largest, 740 B, under the runtime's ~1 KB guidance. A test holds it there.

### Errors, explained

Body-room's table holds: a browser instead of the app, an older DashyHQ, Camera off, `body` refused,
Stop, camera busy, the phone in the background, the phone seat dropping, and someone else's room,
each with the app's name. Each of them **pauses** with the drone, as in Lost tracking. New:

| What | The desktop says |
| --- | --- |
| The sound isn't running (autoplay, or Safari's `interrupted`) | "The browser paused the sound: click to turn it back on" (a button); the particles carry on |
| No Web Audio at all | "This browser can't play the sound. The particles still follow you." |
| Raised hands leave the picture | "Your hands leave the picture when raised: step back" (standing) / "sit back" (seated) |
| Lost tracking | as in the table above, never "error" |
| Lag over 250 ms | "Lag p95 N ms" (screen or sound) |
| The desktop leaves | (the phone) "The screen left. The room ends in 60 s." |

### Demo mode and tests

- **Demo:** one page, as Shape Shift's. The desktop view is on the left and a pretend iPhone on the
  right, with the room running in the page and the phone as `fakeBody({ wobble: false })`. The fake
  is driven by **clips**: short synthetic movements as keyframes of `FakePoints`, eased and struck
  with `fake.set` at 30/s. Clips are code, not recordings. **No recording of a real person goes in
  git.** The script plays everything once: begin, a slow rise, a swell, a sweep to each section,
  holding still, a fast flourish (spread and harmony), a wrist dropping one frame in three, rest, the
  next piece, stepping out (paused, the drone) and coming back. The pretend phone's keys are digits, so they don't
  clash with the desktop's (Space, N, →, M, F, S/O/B): 1 both hands up, 2 arms down, 3 the right hand
  alone up, 4 a sweep, 5 hold still, 0 nobody, A the script again; drag moves the body. **Turn on sound**
  starts the audio (a click). `#/autoplay` plays the script without sound, so `verify-app`
  screenshots show the particles, the figure and the drawer.
- **Tests** (Vitest; Web Audio through a small recording fake in `tests/`, since jsdom has none):
  - **Signals:** the body unit, origin, `h`, `x`, spread and sway from frames at known positions; left
    is the player's left; speed from capture times (with jittered arrival times, the speed is
    unchanged); the 150 ms hold, then absent; seated with wrists gone and shoulders present is rest,
    not lost; shoulders gone is lost.
  - **1€ filter:** jitter at rest under 0.02 u; lag at 3 u/s under 25 ms; correct at 15/s.
  - **Gestures:** each one at its threshold and just under it (begin at 1 s and not at 0.95 s; a
    sweep at 2 u in 500 ms but not at 600 ms, not when vertical, and not twice within 2 s; hold still;
    rest seated and standing; next piece only in rest). Paused at 3 s and not at 2.9 s; back in view;
    ready after 60 s.
  - **Music:** every note from every piece and section is in its scale or chord; for every section, no
    note voice R can play is a semitone from a chord tone, and at least 4 per octave remain (the "can't play wrong" check); hysteresis (a hand
    sitting on a boundary with jitter makes no repeated notes); spread adds voices at 2 and 3.2;
    loudness rises steadily with speed and never goes to silence while seen; the limiter sits on the
    master; the crescendo stays within +6 dB; the pulse's grid and lookahead.
  - **Sound latency:** the formula, with and without `outputLatency`.
  - **Particles:** a seeded step is deterministic; the count adapts (it halves at a p95 over 20 ms and
    grows at under 12 ms for 5 s, within 400-4,000).
  - **The room** (`playGame`, short): frames relayed; `{ conduct }` reaching the phone's snapshot;
    results checked and kept; someone else's seat refused; ending 60 s after the desktop goes; the
    largest snapshot under 1 KB.
  - **The desktop and phone pages:** the sound button for `suspended` and `interrupted`; each error
    message; Copy's text (with no coordinates); the phone page's states.
  - **The demo** plays its script from begin to paused and back, with fake timers.
  - **Test time:** the app's whole suite stays **under 5 s** on the dev machine (#197: CI's check job
    has grown). The PR posts its time from Vitest. No test waits on real timers.
  - `npm run verify-app -- conductor` passes with no phone.

## What changes

**Platform PR (step 2), `packages/body-room/` only:** #196's fix. A `CopyRunLog` component in
`@stacks/body-room/react` (or a `copyRunLog` helper plus markup, as the PR finds simplest). It tries
`navigator.clipboard.writeText`, says "Copied" or "Couldn't copy: select the text below", and on
failure shows the log in a read-only, preselected `<textarea>`, with a `.txt` download as a second
route. It comes with tests (a refusing clipboard shows the text and the message) and a README line.
Mirror and Shape Shift keep their own Copy until #196's own follow-up moves them; that is not this
issue's work. If the owner prefers not to do this here, the app's PR shows the log text itself, and
#196 stays separate.

**App PR (step 3), `apps/conductor/` only:** `app.manifest.json`, `BRIEF.md`, the template's `api/`;
`game/protocol.ts`, `game/signals.ts` (body unit, signals, 1€ filter), `game/gestures.ts`,
`game/music.ts` (pieces, scales, quantisation, the mapping's curves), `game/server.ts` (`defineGame`
with `PhoneLink`); `web/src/`: `App.tsx`, `Screen.tsx`, `Phone.tsx`, `audio.ts` (the graph, built on
a small interface so the tests can use a fake), `particles.ts`, the run log's lines, the demo and its
clips, `demo/setup.ts`; tests as above. Web Audio and Canvas are browser APIs, as Canvas is for Mirror,
so no SDK change is needed. If a second app wants sound later, the graph's start-on-click and latency
readout could move into a package then. If an SDK gap turns up during the work, it stops for a
separate platform PR.

`docs/specs/README.md` gets a Conductor table (in this spec PR).

## Merge plan

1. **Spec PR** (this file and the README's table). **The owner reviews and approves it before any
   code.** Docs only; wait for Deploy.
2. **Platform PR: a run-log copy that can't lose the numbers** (`@stacks/body-room`, #196).
   `@dashnash` code-owner review. (It touches neither `packages/infra/`, `.github/` nor
   `platform/api/`, so the agent review gate doesn't apply; `/code-review` is run anyway and its
   findings are answered on the PR.) `Part of #198` and `Part of #196`. Merged by the merge train once
   the owner approves its head and `check` is green; wait for Deploy. Safe on its own: nothing uses it
   yet. If the owner declines it, skip this step (What changes, above).
3. **App PR: Conductor** (`apps/conductor/`), from a non-`app/` branch because it adds the sensitive
   `body` entry, so it gets `@dashnash`'s code-owner review. `Part of #198` (never `closes`). The PR
   posts the test time and the dev machine's particle measurements. Merged by the merge train; wait
   for Deploy (staging and production smoke checks). Safe on its own: it's a new app. Safe before a
   phone has 1.2.0: older apps get "Update DashyHQ".
4. **Owner step:** the device gate below. The numbered steps are posted on #198 after step 3.

## Owner steps

- **Review this spec**, especially: the mapping table (which hand does what, the gestures and their
  thresholds); the three pieces and the pentatonic "can't play wrong" rule; the desktop deriving
  everything with the room relaying; the latency targets (200 ms p95, a warning at 250 ms, chosen);
  no recording; `private` with Owner/Member; and step 2 (#196's fix here).
- **After step 3, the gate** (about 20 minutes; the exact steps are posted on the issue then):
  1. On a laptop with its own speakers or wired headphones (not Bluetooth), open Conductor (staging),
     sign in, read the safety note, and press Start. Scan the QR with the iPhone and open it in
     **DashyHQ Test** (1.2.0 or newer). Allow the camera.
  2. **Standing:** prop the phone upright in portrait about 2-2.5 m away, off charge. **From here,
     don't touch the phone.** Raise both hands to begin. For about 3 minutes: rise and fall, swell
     with both hands up, sweep to each section, hold still, rest, then the next piece by raising the
     right hand. Step out of view for about 10 s (the drone), and come back. Copy the run log.
  3. **Seated:** switch to Seated on the desktop, re-prop the phone so raised hands stay in view, and
     do the same for about 3 minutes. Copy the run log.
  4. The explained cases: Stop in the app; DashyHQ to the background and back; Camera off for DashyHQ
     Test; the QR link in Safari. Then, in the desktop browser, block sound for the site (or open the
     page without clicking first) and check the Turn on sound button. Each is explained, not broken.
  5. While playing, note the tab's CPU in the browser's task manager, and the particle count and
     frame rate from the drawer.
  6. Optional, a rough end-to-end check: film yourself and the laptop in slow motion while you hold
     still and then make one sharp downbeat. Count the frames between the arm moving and the sound
     swelling (the video's audio track).
  7. Paste both run logs, the CPU figure, and a yes or no for: the particles and music visibly and
     audibly follow your arms, standing and seated; nothing needed the phone after setup; each case
     in step 4 was explained.

## How to check the work

- `npm test`, `npm run typecheck`, `npm run lint`; `tools/app-conformance`; `npm run verify-app --
  conductor`; `cd infra && npx cdk synth -c env=staging -c app=conductor`.
- The gate passes when, from the owner's pasted logs: arm movement visibly and audibly shapes the
  particles and music, standing and seated, without touching the phone; gesture-to-sound and
  gesture-to-screen p50/p95 (with the bound) are posted; and the cases in step 4 are explained. The
  measured numbers tune the targets, the gesture thresholds and the particle count in follow-ups, on
  the owner's word.

## Acceptance (#198)

- [ ] This spec is merged, with the owner's decisions recorded.
- [ ] Gate (owner, real iPhone + desktop): arm movement visibly and audibly shapes the particles and
      music, standing and seated, with no touching the phone after setup.
- [ ] Measured gesture-to-sound and gesture-to-screen latency (p50/p95) is posted, from the owner's
      pasted run logs.
- [ ] No camera frame leaves the phone; only joints travel (body-room's wire, unchanged).
- [ ] Lost tracking, a denied camera, a refused capability, a plain browser and a blocked sound are
      explained, not broken.
- [ ] The demo works with no phone; `npm test`, `typecheck`, `lint`, `tools/app-conformance` and
      `verify-app` pass; the app's tests run in under 5 s.
- [ ] Anything the SDK lacks is raised as a separate platform change (step 2 so far).

## Open risks

- **Latency is unmeasured end to end.** The network legs through us-east-1 and the laptop's audio
  output latency have never been measured. If the p95 comes out well over 250 ms, continuous control
  will feel sluggish. The design leans on slow, continuous parameters to tolerate it, but the gate
  decides.
- **Wrist dropouts close up** (Phase 0: about 1 frame in 3 seated). The 150 ms hold covers single
  drops. Longer gaps fade a voice, which is gentle but could feel like the hand "went quiet". The run
  log's per-wrist presence shows how often it happens.
- **Fast arms blur.** Vision may lose wrists in a fast sweep (motion blur in dim light). This is
  unverified. Sweeps are detected from the frames either side, but a sweep with no wrist in the middle
  may be missed. That is harmless, and logged.
- **Canvas 2D at 4,000 sprites** may not hold 60 fps on an older laptop. The adaptive count is the
  answer, and WebGL is a later option if the gate shows the count pinned at its floor.
- **Browser audio differences:** `outputLatency` may be missing (it is newly Baseline), and Safari's
  `interrupted` state. Both are handled, and the log says which applied.
- The gesture thresholds and mapping ranges are chosen, not measured. The gate's gesture counts and
  the owner's impressions tune them.

## Later (not in this spec)

Two conductors (two phones, or Vision's second body); Bluetooth (#177); recorded performances and
replay, shared in the catalog; a peer path for lower latency (#176); `@stacks/audio`, if a second app
wants sound; WebGL particles; pieces made by the player.

[mdn-autoplay]: https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay
[chrome-autoplay]: https://developer.chrome.com/blog/autoplay
[mdn-state]: https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/state
[mdn-ctor]: https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/AudioContext
[mdn-base]: https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/baseLatency
[mdn-output]: https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/outputLatency
[mdn-target]: https://developer.mozilla.org/en-US/docs/Web/API/AudioParam/setTargetAtTime
