# @stacks/body-room

A propped-up iPhone tracks the player (`native.body`) and a desktop draws them, through a game room
(`gameServer`). This is the shared plumbing for apps built that way. It came from Mirror (#179 Phase
2), and Mirror and Shape Shift (Phase 3) both build on it. Specs: `docs/specs/179-mirror.md` (the wire, the
latency, the errors) and `docs/specs/179-shape-shift.md` ("Reuse, not copy").

Two seats of one person: the desktop (`DEVICE.screen`) creates the room and shows a QR code
(`QrCode` from `@stacks/web`), and the phone (`DEVICE.phone`) scans it and joins in DashyHQ. The
room belongs to whoever joins first; anyone else's seat is told `notYours` and gets nothing. Only
coordinates leave the phone, never a picture.

## Imports

- `@stacks/body-room`: no React, so it is safe in `game/server.ts` and the browser alike.
- `@stacks/body-room/react`: `useRoomClock`, `useBodyPhone`, `CopyRunLog`.

## The wire

```ts
import { pack, unpack, validInput, OUTLINE_POINTS, QUANT, type PhoneInput, type WireFrame } from '@stacks/body-room';
const input = pack(frame, seq, tcServerMs); // { s, tc, p, j: 38 ints 0-999 (-1 absent), o?: ≤ 128 ints }
const back = unpack(input);                 // a BodyFrame again (c = 1, t and ms 0, size 720x1280)
```

- One input per camera frame (≤ 30/s, unreliable). `validInput` checks every field: inputs come from
  a browser. The largest is under 800 B (the room's limit is 4 KB).
- `WireFrame` is an input plus `at`, the server time it arrived.

## The room (`game/server.ts`)

```ts
import { defineGame, type GameRoom } from '@stacks/game-server';
import { PhoneLink, SCREEN_GONE_END_MS, type LinkEvent } from '@stacks/body-room';

export default defineGame<State, LinkEvent | MyEvent, Snapshot>({
  tickHz: 60, maxPlayers: 3, maxSeatsPerUser: 2,
  init: (room) => ({ room, link: new PhoneLink(room) }),
  onJoin: (s, p) => { if (!s.link.join(p)) return; /* the owner's seat */ },
  onLeave: (s, p) => s.link.leave(p),
  onInput: (s, p, input) => { const f = s.link.input(p, input); /* a new, valid frame, or null */ },
  onEvent: (s, p, e) => { if (s.link.event(p, e)) return; /* an object from the owner's screen seat */ },
  tick: (s) => { if ((s.link.screenGoneMs() ?? 0) >= SCREEN_GONE_END_MS) s.room.end(results(s)); },
  snapshot: (s, p) => s.link.mine(p) ? { ph: s.link.status(), f: s.link.liveFrame() ?? undefined, msg: s.link.message() } : { refused: true },
});
```

- `PhoneLink` keeps `owner`, `phone` (the seat), `frame` (the newest), the phone's `reported` status
  and `msg`, `heardAt`, `screenGoneAt`. `mine(p)`, `isPhone(p)`, `isScreen(p)`, `screens()`.
- `event()` answers `{ ping: c }` from the owner's seats with `{ pong: { c, s } }` (`s` the server's
  live clock), takes the phone's `{ status, message? }` and `{ stats }` (relayed to the owner's
  screens when `validStats` passes), and returns `true` for those and for anything else: someone
  else's seat, any other phone event, a replaced phone seat. `false` means the event is from the
  owner's `screen` seat (the desktop's controls) and is the app's.
- `status()`: `none` (no phone), `away` (nothing for `AWAY_MS`, 3 s), or what the phone reported
  (`starting` until it does).
- `SCREEN_GONE_END_MS` (60 s): how long to keep a room after its desktop goes; the app ends it.

## The phone page (`@stacks/body-room/react`)

```tsx
// Snapshots come at the room's tick (up to 60/s): keep the same object while nothing changed.
const same = (a, b) => a && a.run === b.run && a.opts.mode === b.opts.mode && a.opts.outline === b.opts.outline && a.opts.preview === b.opts.preview;
const room = useGameRoom<Snap, PhoneInput, PageEvent | LinkEvent>(roomId, { device: DEVICE.phone,
  onState: (s) => setSettings((k) => (same(k, s) ? k : { opts: s.opts, run: s.run })), onEvent: (e) => 'pong' in e && phone.onPong(e.pong) });
const phone = useBodyPhone({ app: 'Shape Shift', live: room.status === 'live', sendEvent: room.sendEvent,
  sendInput: room.sendInput, settings, prompt: 'Hold a T to start.' });
// phone.status, phone.says, phone.canRestart, phone.stop(), phone.startAgain()
```

- It asks for the camera (`body.requestPermission`), then runs `native.body.start` with `settings.opts`
  (`{ mode, outline, preview }`), 64 outline points and `prompt`, keeping the screen awake and in
  portrait. It restarts when the settings change or `run` goes up (the desktop's Start again);
  `prompt` is read at each (re)start. `stop()` holds until one of those, even before tracking began.
- Frames are numbered from 1 when the page loads (`s`), never 0: the room takes 0 as a new stream
  (a rejoining phone's new seat starts over anyway).
- It sends `{ status }` (`starting`, `live`, `paused`, `stopped`, `unsupported`, `old`, `denied`,
  `forbidden`, `failed`), `{ stats }` about once a second (`PhoneStats`: the app's `BodyStats` plus
  `page`, `bound`, `rtt`, `app`), and one packed frame per camera frame with its capture time on the
  server's clock (none until the first pong).
- `useRoomClock(live, sendEvent)` alone: `{ clock, onPong }` for the desktop.

## Clock and latency

`ClockSync`: `add(c, s, now)` per pong; `offset`, `bound` (half the best round trip in 30 s), `rtt`,
`toServer(local)`. `latencyParts(frame, drawnServerMs, phoneP50)` → `{ total, onPhone, toServer,
toDraw }` ("capture to draw"). `percentile(values, p)` is nearest rank.

## Drawing (desktop)

- `drawFigure(ctx, frame, { show: 'skeleton' | 'outline' | 'both', mode, alpha, outline? })` draws as a
  mirror (the player's left hand on the screen's left): bones only between present joints, upper body
  without the waist and legs. `COLORS`.
- `new Stage(clock, () => runLog)`; `stage.update(snap, now, phoneStats)` once per animation frame
  (returns true for a new frame, and measures its latency); `stage.cur`, `stage.alpha`, `stage.faded`
  (`phone`, `stale` after `STALE_MS`, `lost` when not `isTracked`), `stage.parts`, `stage.outline(now)`
  (held `OUTLINE_HOLD_MS` when a frame comes without one), `stage.reset()`. `fadeStep`, `FADED`.

## Words and checks

- `screenSays(app, status, msg?)`, `phoneSays(app, status, msg?)`, `notYoursSays(app)`: what each page
  says for each phone status.
- `statusOf(nativeError, native.available)`, `validOpts`, `validStats`, `DEFAULT_OPTS` (`upper`,
  outline on, `inset` preview), `PHONE_STATUSES`.

## Run log

`new RunLog(mode, now, 'Shape Shift run log (#179 Phase 3)')`: `frame(latency, bound, tracked, now)`
(the stage calls it), `stats(phoneStats, now)`, `change(what, now)`, `rate(now)`, `latencyNow(now)`,
`latencyAll()`, `path()` (thermal and degrade changes), `summary(now)` (`RunSummary`, for the room's
results), `text(now, extraLines)` (Copy: numbers only, no coordinates, no picture). `clock(seconds)`
formats `m:ss`.

`<CopyRunLog text={() => log.text(now(), lines)} disabled={!run} resetKey={runId} fileName="conductor.txt" />`
from `@stacks/body-room/react` (#196) is the Copy button. "Copied" shows for `COPIED_MS`. If the
clipboard refuses or is missing, it says "Couldn't copy" and shows the text read-only and selected,
with a `.txt` download, so the numbers can't be lost. A new `resetKey` (a new run) clears both. `copyText(text)` → `Promise<boolean>` (never throws) for a page's own button.

## Demo and tests

`fakeBody` from `@stacks/native` stands in for the phone (`set(points)` strikes any synthetic pose),
and `playGame` from `@stacks/testing` runs a room. Synthetic poses only: no recording of a real
person goes in git.
