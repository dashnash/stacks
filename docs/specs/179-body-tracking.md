# Body tracking: the `native.body` capability (Shape Shift, Phase 1)

**Kind:** a platform task (`native/protocol`, `native/ios`, `packages/native`, `packages/manifest`,
`scripts/pr-paths.mjs`; needs `@dashnash` review), then an app PR (Gyro Gym's Body panel, which adds
the sensitive `body` entry, so it is code-owner reviewed too). Issue #179, Phase 1 only. Phase 2
(Mirror) and Phase 3 (Shape Shift) are not in this spec.

## Why

Shape Shift needs the player's body as the controller: a propped-up iPhone watches the player, and
the desktop draws their wireframe. Today the page can get nothing from the camera except
`camera.locate`'s QR rays (#167). This adds a stream of 2D body joints, and optionally an outline,
from the DashyHQ app to the page at the camera's rate. **No camera frame ever reaches the page.**

## Decisions the owner settled (don't reopen)

From the issue and the Phase 0 results the owner accepted with the go
([results](https://github.com/dashnash/stacks/issues/179#issuecomment-7331318593),
[Phase 1 spec](https://github.com/dashnash/stacks/issues/179#issuecomment-7331367018)):

1. iPhone with the DashyHQ app only; 2D; no Bluetooth in this version.
2. **Front camera**, phone upright in portrait. The back camera is optional, not required.
3. **30/s** target, the camera's rate. **The outline runs with the pose**, mask quality `balanced`.
4. Coordinates are **unmirrored**: the person's left is `left*` (Phase 0 device check 10). The
   protocol says so; the page mirrors only when it draws.
5. **Seated mode has no waist.** Hips and root were never seen seated, so upper-body consumers use
   the neck, shoulders, elbows and wrists.
6. **Missing joints are absent, not guessed.** About 1 frame in 3 lost a wrist at under 5 ft seated.
7. **Several people:** follow the biggest body for now, and flag it in every frame. Per-person
   masks (`VNGeneratePersonInstanceMaskRequest`) are later.
8. **Telemetry is the heat test** (the 10-minute run was skipped): rate, drops, latency and thermal
   state go to the page, and the capability **degrades on purpose** when the phone gets hot.

Measured in Phase 0 (iPhone 14 Pro, iOS 27.2.1, front camera, seated, 60 s each; the only
measurements): pose 30 frames/s processed, 20.4/s tracked, p95 59.2 ms capture to result; outline
30/s, p95 70.2 ms; no drops; thermal `nominal`. Nothing else has been measured.

## Choices this spec makes (the owner may change them before code)

- **A new capability, `body`**, sensitive, not a widening of `camera` (which means `camera.locate`
  only). An app declares `"native": ["body"]` and needs nothing else: `body` alone opens the front
  camera for tracking. Adding it to an app is a platform decision like `motion` and `camera`
  (code-owner review).
- **Purpose string** (one per app build, so it covers both camera uses), replacing today's:
  "Apps you use in DashyHQ can use the camera to find your screen or to follow your movements in a
  game. They get only positions, never the picture."
- **Coordinates:** 0-1 in the upright portrait picture as the camera sees it (unmirrored), origin
  **top left, x to the right, y down** (canvas order, so pages draw without flipping y). The
  picture's size comes with every frame (`size`, 720x1280), because x and y are fractions of
  different lengths: angles need `x * w` and `y * h`. Always portrait: the shell asks the rotation
  coordinator for the portrait angle, not the live one, so turning the phone doesn't swap the axes.
  Landscape propping is not supported in this version.
- **Joints:** Vision's 19, by the names of `VNHumanBodyPoseObservation.JointName` (`nose`,
  `leftEye`, `rightEye`, `leftEar`, `rightEar`, `neck`, `leftShoulder`, `rightShoulder`,
  `leftElbow`, `rightElbow`, `leftWrist`, `rightWrist`, `root`, `leftHip`, `rightHip`, `leftKnee`,
  `rightKnee`, `leftAnkle`, `rightAnkle`). A joint below `minConfidence` (default 0.3, the Phase 0
  threshold) is left out of the frame.
- **Camera:** front only. `camera: 'back'` answers `unsupported` for now. It is cheap to add later,
  but nobody has measured it.
- **What the phone shows:** the app's own camera picture, **mirrored for display** (like a mirror),
  with the tracked skeleton and outline drawn over it by the app, a framing line and a Stop button.
  Two layouts, chosen by the page:
  - `preview: 'full'` (default, for a propped-up phone): the picture covers the screen. The page
    keeps running underneath (presented over full screen, so the web view stays in the window), but
    is not visible. The player sees themselves, big enough to frame from a few metres away.
  - `preview: 'inset'`: a small picture (a third of the screen's width, 9:16) at the bottom left,
    above the safe area, with a small Stop. The page stays visible and usable around it; pages get
    `--stacks-native-body-inset` (its height plus margin) to keep clear of it, as the Share button
    does with `--stacks-native-share-inset`. Gyro Gym's panel uses this.
  - The framing line is by mode: "Sit back until both hands show" (`upper`) or "Step back until
    your feet show" (`full`), or the page's `prompt` (at most 120 characters). Under it the app
    shows "Tracking" or "Can't see you", so the player knows without touching the phone.
  - There is no hidden mode: while tracking runs, the picture is on screen, so the person always
    knows the camera is on (and iOS shows its camera dot).
- **Wire format** (`native/protocol/v1.json`, `events.body`): on the existing event channel, once
  per display frame, a batch holding every frame since the last one (usually one; at most 4, the
  oldest dropped first when the page stalls), plus `stats` about once a second:

  ```json
  {
    "frames": [
      {
        "t": 12.345,
        "ms": 58.1,
        "size": { "w": 720, "h": 1280 },
        "people": 1,
        "joints": {
          "nose": { "x": 0.512, "y": 0.201, "c": 0.93 },
          "leftWrist": { "x": 0.811, "y": 0.402, "c": 0.41 }
        },
        "outline": [
          [0.41, 0.18],
          [0.44, 0.17]
        ]
      }
    ],
    "stats": {
      "state": "running",
      "hz": 30,
      "level": 0,
      "thermal": "nominal",
      "outline": true,
      "captured": 30,
      "processed": 30,
      "tracked": 20.4,
      "drops": {
        "late": 0,
        "outOfBuffers": 0,
        "discontinuity": 0,
        "other": 0,
        "failed": 0
      },
      "latency": { "p50": 55.8, "p95": 59.2 },
      "vision": { "p50": 16.4, "p95": 18.2 }
    }
  }
  ```

  - `t`: seconds from the stream's start to the frame's capture. `ms`: capture to the moment the
    app hands the frame to the page (not glass to glass). `people`: bodies Vision found (the joints
    are the biggest one's). `0` means nobody: `joints` is `{}`, and there is no `outline`.
  - `outline` (only when asked for and not degraded away): the biggest person blob, traced and
    resampled to `outlinePoints` evenly spaced points (default 64, 16-128), clockwise on screen.
    Vision's mask covers everyone in frame, so a second person touching the player joins the blob.
  - Numbers have 3 decimals (0.001 of 1280 px is about 1.3 px); `c` 2.
  - `stats` covers the last second, except `drops`, which count from the start: `captured`,
    `processed` (with a Vision result) and `tracked` per second, where tracked means three quarters
    of the mode's required joints are present (9 of 12 standing: shoulders, elbows, wrists, hips,
    knees, ankles; 5 of 6 seated: shoulders, elbows, wrists). `latency` and `vision` are nearest-rank
    percentiles in ms over the last 5 s. `state`: `running`, `paused` (the app is in the background)
    or `interrupted` (iOS took the camera away, e.g. a call, or iPad Split View).

- **Bytes:** a frame with all 19 joints is about 0.9 KB, and with a 64-point outline about 1.8 KB.
  That is about 27 KB/s pose only, and 54 KB/s with the outline, from the app to its own page
  (computed from the format, not measured). The largest possible frame (19 joints, 128 points) is
  about 2.7 KB, and a test holds every frame under **4 KB**, the room's input message limit
  (`packages/game-server/README.md`), so Phase 2 can forward one frame per input message at 30/s
  (the limit is 60/s). Shrinking it for the room (fewer points, quantised) is Phase 2's choice.
- **Degrading on purpose** (`ProcessInfo.thermalState`). The level rises at once and falls one step
  only after the state has stayed lower for 30 s. The page sees `level`, `hz` and `outline` in
  `stats`:

  | Thermal state | Level | Pose                  | Outline           |
  | ------------- | ----- | --------------------- | ----------------- |
  | nominal       | 0     | as asked (up to 30/s) | as asked          |
  | fair          | 1     | as asked              | every other frame |
  | serious       | 2     | as asked              | off               |
  | critical      | 3     | 15/s at most          | off               |

  The table lives in `v1.json` (`events.body.degrade`), so Core and the fake both test against it.

- **`requestPermission`** answers the camera question (`granted` or `denied`), showing iOS's prompt
  the first time, so a page can explain "Camera access is off" before starting. It is not needed
  first: `start` asks too.
- **No web fallback** for tracking: outside the app `source` is `'none'` and `ready` rejects with
  `unsupported`. Demo mode and tests use `fakeBody`, which is synthetic only. **No recording of a
  real person goes in git.**

## What changes

### PR 2: the `body` capability (platform)

One PR, the way #167's camera capability was one PR. The protocol README says `v1.json`, Core and
`packages/native` change together, and both test suites enforce it: `BridgeTests` requires
`v1.json`'s calls to equal Core's call table, and `native.test.ts` requires them to equal the client's.
A change to Core's sources also ships to TestFlight (`ios.yml`). Splitting the protocol from
`native/ios`, as the issue's draft plan did, would fail CI, or would release an app that lists calls
it can't answer.

**Manifest and review**

- `@stacks/manifest`: `body` in `NATIVE_CAPABILITIES` and `SENSITIVE_NATIVE_CAPABILITIES`;
  `scripts/pr-paths.mjs` `SENSITIVE_NATIVE` too (an app branch can't add it; any other PR that
  adds it is platform work). Tests for both.

**Protocol** (`native/protocol/v1.json`, additions to protocol 1)

- `body.requestPermission` → `{ permission: 'granted' | 'denied' }`.
- `body.start` `{ mode: 'full' | 'upper', outline, outlinePoints, hz, minConfidence, camera, preview, prompt }`
  → `{ channel, hz, size, camera }`. `hz` is clamped to 10-30 (default 30), `outlinePoints` to
  16-128, and `minConfidence` to 0.1-0.9. `mode` defaults to `full`, `outline` to false and
  `preview` to `full`. Starting again stops the previous stream (one per page).
- `body.stop` `{ channel }`.
- All three are `origins: "app"`, `capability: "body"`. `events.body`: the batch above, its
  `degrade` table, and the allowed keys of a frame and of `stats`.
- `minShellVersion` stays `1.0.0`: pages check `native.body.available`, and an older app says
  "Update DashyHQ" in the page's own words.

**`@stacks/native`**

- `native.body`, shaped like `native.motion`:

  ```ts
  if (native.body.available) {
    if ((await native.body.requestPermission()) !== "granted") {
      /* explain: Settings > DashyHQ > Camera */
    }
    const stop = native.body.start(
      {
        mode: "upper",
        outline: true,
        preview: "inset",
        onStats: (s) => show(s),
        onError: (e) => explain(e.code),
      },
      (frame) => draw(frame), // one call per frame: { t, ms, size, people, joints, outline? }
    );
    stop.source; // 'native' | 'none'
    await stop.ready; // { hz, size, camera }; rejects with NativeError
    stop();
  }
  ```

  - Errors (`NativeError`, through `ready` before it settles, then `onError`): `unsupported` (a
    browser, an app before 1.2.0, no front camera), `forbidden` (`body` not declared, or camera
    access off: `requestPermission()` says which), `cancelled` (the person pressed Stop), `failed`
    (the camera is busy, e.g. `camera.locate` is running, or the capture session failed).

- Helpers: `BODY_JOINTS`, `BODY_BONES`, `requiredJoints(mode)`, `isTracked(frame, mode)` (the
  stats' definition), `mirrored(frame)` (x → 1 - x and left ↔ right names, for drawing), `DEGRADE`.
- `fakeBody({ wobble, now, setInterval, clearInterval })` for `installFakeNative`: synthetic,
  scripted poses `tPose`, `armsUp`, `wave` (animated), `seated` (no hips, knees or ankles),
  `seatedWristDrop` (the right wrist missing one frame in three) and `nobody`. `pose(name)` picks
  one (number keys in a demo), `move(dx, dy)` shifts it (drag), and `thermal(state)` drives the
  degrade table. `deny()` makes the camera refuse, and `stopByUser()` acts like Stop. With
  `wobble` it sways and cycles poses when untouched, so screenshots move. The outline is the joints'
  padded convex hull, resampled. Stats are made up from the fake's own clock (`processed` = `hz`).
- README: a "Body" section in Game kit (under ~300 lines in total).

**`native/ios` Core** (Foundation only, tested on Linux), porting the spike's tested code
(`spike/179-body-tracking`: `Body.swift`, `Outline.swift`, `Run.swift`) and its tests:

- `BodyKit.start(args)` / `.permission`: arguments, clamps and defaults.
- `BodyFrame` and its encoder: Vision's bottom-left points become top-left, joints below
  `minConfidence` are dropped, numbers are rounded, the keys are exactly the protocol's, and every
  frame stays under 4 KB.
- `TrackedBody.biggest`, `MaskGrid` (sample, biggest blob, Moore boundary), `resample`.
- `BodyStats`: a rolling one-second window of capture, processed, tracked, drops by reason, and
  5-second latency and Vision percentiles (nearest rank).
- `BodyDegrade`: thermal state to level, with the 30 s hysteresis, against `v1.json`'s table.
- `BodyBatcher`: the frames since the last display tick (at most 4) plus stats when due.
- `BridgeProtocol`: the three calls and the `body` capability.

**`native/ios` App** (the iOS layer: not compiled on the session's host, built by `ios.yml`)

- `BodyTracker.swift`: the front camera at 1280x720 and up to 30/s, 4:2:0 bi-planar (no BGRA),
  unmirrored, stabilisation and Center Stage off, `alwaysDiscardsLateVideoFrames`, drop reasons
  from `didDrop`. Vision's `VNDetectHumanBodyPoseRequest` and, when the outline is on,
  `VNGeneratePersonSegmentationRequest` (`balanced`, one-component 8-bit) through one
  `VNSequenceRequestHandler`, told the portrait orientation rather than rotating pixels. Every
  pixel buffer is released in the delegate. There is no photo or movie output and no image
  encoding, and nothing is written to disk.
- `BodyPreview.swift`: the full and inset layouts, with the skeleton and outline drawn from the same
  `BodyFrame`, the framing line and Stop.
- `GameKitHardware`: `startBody` / `stopBody`, the display-link flush (shared with motion), the
  thermal state observer, pause in the background and resume, stop and remove the preview on a new
  document (`reset()`), and refuse to run alongside `camera.locate` (`failed`, "The camera is in use").
- `NativeHandlers`: the three calls. `project.yml`: the purpose string above. `VERSION`: 1.2.0.

**Docs:** `packages/native/README.md`; `docs/NATIVE_APP_SPEC.md` (the sensitive list, the Camera
kit row, and the build plan ticked); `docs/PLATFORM_SPEC.md` (the manifest's `native` line lists
`body`).

### PR 3: Gyro Gym's Body panel (app, with the sensitive `body` entry)

Opened as a platform-reviewed PR, not on an `app/` branch (`pr-paths.mjs` refuses a sensitive
addition there). Changes only `apps/gyro-gym/`.

- Manifest `"native": ["motion", "haptics", "screen", "body"]`.
- A **Body** tab (`#/body`):
  - Start and Stop; Full body or Upper body; Outline on or off; draw Skeleton, Outline or Both;
    Preview inset or full screen. Keeps the screen awake while running.
  - A canvas, mirrored for display, drawing joints and bones from `BODY_BONES`. When the frame isn't
    tracked (`isTracked`), the skeleton fades and the panel says "Can't see you" rather than
    guessing. It shows `people` when more than one.
  - Live stats from `onStats`: frames reaching the page per second (counted by the page itself),
    `processed`, `tracked`, drops, latency and Vision p50 and p95, thermal state, level, and whether
    the outline is on.
  - A run log since Start: the elapsed time, the thermal path (each change, with its time), level
    changes, the page's frame rate and `tracked` per minute, and latency over the run. **Copy**
    puts it on the clipboard as text for the issue (with the app version from `app.info`; no
    phone name, no picture).
  - Explains each error: outside the app ("Open Gyro Gym in the DashyHQ app"), an older app
    ("Update DashyHQ"), camera access off ("Turn on Camera for DashyHQ in Settings"), Stop, and
    busy.
- Demo mode uses `fakeBody({ wobble: true })`, with number keys for the poses, drag to move, and a
  "heat" control that steps the fake's thermal state.

## Tests

- `@stacks/manifest`: `body` is known and sensitive. `pr-paths`: adding `body` to an app is platform
  work, and refused on an `app/` branch.
- `@stacks/native` (Vitest), against `v1.json`:
  - the calls and their origins and capabilities; `body.start` over the bridge (frames, stats,
    `ready`);
  - each error code: `unsupported` in a browser and on an older app, `forbidden` for undeclared and
    for camera off, `cancelled` on Stop, `failed` when busy;
  - one stream per page; `stop` stops it;
  - `mirrored` and `isTracked`; the fake's poses, its dropped wrist and its degrade path against
    the table;
  - **no picture**: the protocol's frame and stats examples hold only the allowed keys, with numbers
    in range; a fake frame with every joint and 128 points is under 4 KB; and a source check that
    `native/ios/App/Body*.swift` has no photo or movie output, asset writer, or JPEG or PNG
    encoding.
- Core (XCTest on Linux):
  - argument clamps; the encoder (flipped y, dropped joints, rounding, exactly the allowed keys,
    the 4 KB cap with the largest frame);
  - the spike's tests for the biggest body, the mask grid, boundaries and resampling;
  - stats windows and drop reasons; degrade levels and hysteresis with fake thermal states, against
    `v1.json`;
  - the batcher's cap;
  - the router refuses `body.*` from an app without `body`, from the portal and from iframes.
- Gyro Gym (Vitest):
  - the panel with the fake: it draws, fades on `nobody` and on a dropped wrist, and shows the stats
    and the degrade;
  - each error explained; Copy's text;
  - `npm run verify-app -- gyro-gym` passes with no phone.

## Merge plan

1. **Spec PR** (this file, `docs/specs/README.md`, `docs/NATIVE_APP_SPEC.md`'s Camera kit row and
   build plan). The owner reviews and approves before any code. Wait for Deploy.
2. **PR 2, the `body` capability** (platform: `@dashnash` review, plus an agent review of the head
   commit). Merge, then wait for **Deploy** and for **`ios.yml`'s release run** (TestFlight, both
   apps, 1.2.0). Safe on its own: no app declares `body` yet.
3. **PR 3, Gyro Gym's Body panel** (code-owner review for the sensitive entry). Wait for Deploy.
   Safe before the phone has 1.2.0: older apps get "Update DashyHQ".
4. **Owner step:** the gate below on the owner's iPhone.

`Part of #179` on every PR (not `closes`); Phases 2 and 3 follow in their own PRs.

## Owner steps

- Agree to the purpose string's wording (above) when reviewing this spec, or change it.
- After step 3: the gate on a real iPhone with **DashyHQ Test** 1.2.0 from TestFlight. The numbered
  steps are posted on the issue then, about 20 minutes:
  1. Open Gyro Gym (staging), Body. Allow the camera.
  2. Prop the phone upright in portrait, off charge, Low Power Mode off. **Seated, upper body,
     outline on**, for 2 minutes. **Standing, full body, outline on**, for 2 minutes. Try both
     preview layouts.
  3. **Seated, pose and outline, for 10 minutes** without touching the phone, then Copy and paste
     the run log on the issue.
  4. Press Stop, then switch apps and back during a run: Stop is explained, and the run pauses and
     resumes.
  5. Turn Camera off for DashyHQ Test in Settings, open the Body tab and start: it explains. Turn it
     back on.

## How to check the work

- `npm test`, `npm run typecheck`, `npm run lint`; `swift test --package-path native/ios/Core`;
  `npm run verify-app -- gyro-gym`; `ios.yml` green on PR 2 (simulator build) and on `main`
  (release).
- The gate passes when, from the owner's numbers:
  - frames reach the page at **27/s or more** (30/s within 10%), seated and standing, with
    the outline on;
  - the 10-minute run reports its thermal path and any level change;
  - Stop, the background and camera-off cases are explained rather than broken.

## Acceptance (Phase 1)

- [ ] This spec is merged, with the owner's choices recorded.
- [ ] Gate on a real iPhone (DashyHQ Test): Gyro Gym's Body panel shows the live skeleton and outline
      at 30/s or within 10%, front camera, seated and standing. Stats are visible, and a
      10-minute run reports its thermal path and any degrading. The owner pastes the numbers.
- [ ] An app without `body` is refused (`forbidden`), with tests in Vitest and XCTest. Camera
      access off is explained.
- [ ] No frame or image crosses the bridge, shown by the protocol schema and tests.
- [ ] Demo mode and `npm run verify-app -- gyro-gym` work with no phone, using `fakeBody`.
- [ ] `npm test`, `typecheck` and `lint` pass; `ios.yml` is green.
- [ ] Docs: `packages/native/README.md` (under ~300 lines), `docs/NATIVE_APP_SPEC.md`,
      `docs/PLATFORM_SPEC.md`.

## Open risks (from Phase 0, carried into the gate rather than blocking it)

Standing full body (feet in frame), pose and outline together (assumed to fit within 33 ms, not
measured), heat past 60 s, dim light, a second person, mask quality levels, and phones older than
an iPhone 14 Pro. Also new here: whether WebKit slows the page's timers while the full-screen
preview covers it. The gate's frame rate in full-screen preview shows it. If it does, Phase 2 uses
the inset.

## Later (not in this spec)

The back camera; landscape propping; per-person masks (`VNGeneratePersonInstanceMaskRequest`) and
choosing whom to follow; 3D pose; a web fallback; Bluetooth (#177) and peer hosting (#176).
