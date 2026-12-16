# Local Bluetooth controllers: a BLE transport under `RoomServer`

**Kind:** a platform task. It touches `packages/game-server`, `packages/web`, `packages/native`,
`packages/demo`, `packages/testing`, `packages/manifest`, `native/protocol` and `native/ios`, so it
needs `@dashnash` review and, for `packages/`, the agent-review marker (#111). After that comes an
app PR, Whee's Local mode (#176 D). Issue #177.

**Status: decided (2026-12-14).** The owner approved every recommendation, D1–D11 option (a), and
asked for the build to start ([#177](https://github.com/dashnash/stacks/issues/177)). The
[Stage A device checks](#stage-a-before-any-code-about-30-minutes) have not been run yet. They no
longer block the SDK and iOS PRs, but they must be posted before Whee turns Local on (merge plan step 9).
Every vendor claim below links to the vendor's own document. A claim the docs don't settle is
marked **[device]** and listed under [Device checks](#device-checks-open-until-the-owner-posts-results).

## Why

Whee (`apps/sky-shot/`) is evaluating how a controller connects (#176). Its third mode, **Local**,
has the phone talk straight to the desktop over Bluetooth Low Energy, with no Wi-Fi, cellular or
server in the path during play. This spec adds that link as a **reusable game transport**:

- The game runs in the desktop tab (#176 part A).
- The phone runs the DashyHQ app as a BLE peripheral.
- The desktop's Chrome or Edge is the BLE central, through Web Bluetooth.
- Any `gameServer` app can offer it. `defineGame` and `useGameRoom` don't change.

## Settled by the issue (don't reopen)

1. The desktop is the **central** (Web Bluetooth) and the phone is the **peripheral** (`CBPeripheralManager` in the iOS app).
2. The phone proves its seat with its **signed join ticket**. The desktop host checks it the same way it does for WebRTC.
3. The messages are **the same shapes as `src/protocol.ts`**: `InputMessage`, `StateMessage`, `ServerEvent`, `ClientEvent`.
4. Every lifecycle case maps onto the existing **20 s seat grace** (`REJOIN_GRACE_MS`) and onto "game over".
5. When Local isn't possible, the page **says so** and offers the WebRTC modes.
6. It **depends on #176 part A**, a room hosted in the desktop tab. This spec doesn't build part A. [§ Plugging into #176 part A](#plugging-into-176-part-a)
   says what this feature needs from it.

## Support matrix

What the vendors document as of 2026-12-14. Current Chrome Stable is 160. The last column is what a real
device still has to confirm (see [Device checks](#device-checks-open-until-the-owner-posts-results)).

### Desktop (the central: Web Bluetooth)

| Browser / OS | Documented status | Source | Device check |
|---|---|---|---|
| Chrome, macOS | On by default since Chrome 56. Needs OS X Yosemite or later | [chromestatus 5264933985976320](https://chromestatus.com/feature/5264933985976320): "In Chrome 56, this shipped on Android, ChromeOS, and macOS"; [implementation-status.md](https://github.com/WebBluetoothCG/web-bluetooth/blob/main/implementation-status.md) | A1–A6 |
| Chrome, Windows | On by default since Chrome 70. Needs Windows 10. The status page names both **1703** and **1706** as the minimum and contradicts itself | chromestatus, same page: "In Chrome 70 it is shipping on Windows 10"; implementation-status.md | A7 |
| Edge (Chromium), macOS and Windows | Same engine as Chrome. "Supported as of version 79" (WebBluetoothCG, not a Microsoft doc). Users are asked each time unless an admin policy changes that | implementation-status.md; [Edge policy `DefaultWebBluetoothGuardSetting`](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/defaultwebbluetoothguardsetting): "the default value ('AskWebBluetooth', meaning users are asked each time) is used" | A8 |
| Chrome, Linux | **Behind a flag** ("partially implemented and not supported") | implementation-status.md; chromestatus: "For earlier versions of Windows and Linux, it is still behind a flag"; Chromium `runtime_enabled_features.json5` lists WebBluetooth as on by default only on "Android, ChromeOS, iOS, macOS and Windows" | none: unsupported, Local hidden |
| ChromeOS | On by default | chromestatus, above | not in scope |
| Safari (macOS) | **None.** WebKit's position: *oppose* (privacy, security, device independence) | [WebKit standards positions](https://webkit.org/standards-positions/) (issue #570); MDN BCD: Safari `false` | none: Local hidden |
| Firefox | **None.** Mozilla's position: *negative* | [Mozilla standards positions](https://mozilla.github.io/standards-positions/#web-bluetooth): "The Web Bluetooth CG has opted to only rely on user consent, which we believe is not sufficient protection"; MDN BCD: Firefox `false` | none: Local hidden |

Rules every desktop page must follow:

- **Secure context only.** The interface is `[Exposed=Window, SecureContext]` ([Web Bluetooth spec](https://bluetooth.spec.whatwg.org/); [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API): "can only be used in a secure context"). Stacks apps are served over HTTPS and the demo runs on `localhost`, so both are fine.
- **Window only, not Workers.** `Exposed=Window` above means the radio code must live on the tab's main thread, even if #176 A moves the tick loop into a Worker (see [Plugging into #176 part A](#plugging-into-176-part-a)).
- **A user gesture is needed for `requestDevice()`.** Spec: "Check that the algorithm is triggered while its relevant global object has a transient activation, otherwise throw a SecurityError." `device.gatt.connect()` on a device the page already holds needs no gesture. That is inferred from the spec, where the only transient-activation check is in `requestDevice`. **[device] A4**
- **Permissions policy `bluetooth`**, whose default allowlist is `["self"]` ([spec §11.1](https://bluetooth.spec.whatwg.org/); shipped in [Chrome 104](https://chromestatus.com/feature/6439287120723968)). Our app pages are top-level documents with `X-Frame-Options: DENY` (`packages/infra/src/platform-stack.ts`, `AppHeaders`), and no `Permissions-Policy` header turns it off. Nothing to change. A future `Permissions-Policy` header must keep `bluetooth=(self)`.
- **`getAvailability()`** says whether there is a radio at all, "regardless of whether it is powered on or not"; "an adapter that's disabled through software should count as available". It may resolve `false` if the user blocked the permission ([spec §3.5](https://bluetooth.spec.whatwg.org/), [Chrome 78](https://chromestatus.com/feature/6229592081694720)). So it can hide Local when there is no adapter, but it **can't** tell us the radio is off. That shows up only when the chooser or connect fails.
- **Remembered devices (`getDevices()`) are not available.** The feature is "In developer trial (Behind a flag)" ([chromestatus 4797798639730688](https://chromestatus.com/feature/4797798639730688)), and `kWebBluetoothNewPermissionsBackend` is `FEATURE_DISABLED_BY_DEFAULT` in Chromium 160 (`content/public/common/content_features.cc`). `watchAdvertisements()` is "No longer pursuing" ([chromestatus 5180688812736512](https://chromestatus.com/feature/5180688812736512)). **Design consequence:** a new page load always needs the chooser again. In this design that is fine, because reloading the host tab ends the room (#176 A item 5).
- **macOS privacy.** Bluetooth is an app permission under Privacy & Security ([Apple: Mac privacy settings](https://support.apple.com/guide/mac-help/change-privacy-security-settings-on-mac-mchl211c911f/mac): "Allow apps to use Bluetooth® on this Mac"). When the browser lacks it, Chrome's chooser says "Google Chrome needs Bluetooth access to continue pairing" and links to System Settings (Chromium `components_google_chrome_strings.grd`). **[device] A2:** what the first use looks like, and what happens after a denial.
- **Windows privacy.** No vendor doc found. **[device] A7**

### Phone (the peripheral: the DashyHQ app)

| Platform | Status | Source |
|---|---|---|
| Mobile Safari, or any iOS browser | **No Web Bluetooth.** All iOS browsers use WebKit, which opposes it, and Chromium plans no iOS implementation | WebKit position, above; implementation-status.md: "iOS: … no implementation planned in the Chromium codebase" |
| DashyHQ app (iOS) | Can act as a **peripheral** with `CBPeripheralManager` | [`CBPeripheralManager`](https://developer.apple.com/documentation/corebluetooth/cbperipheralmanager) |
| Android | Out of scope (there is no Android app) | n/a |

What iOS allows a peripheral app:

- **Advertising is limited to two keys.** "The peripheral manager only supports two keys: CBAdvertisementDataLocalNameKey and CBAdvertisementDataServiceUUIDsKey" ([`startAdvertising(_:)`](https://developer.apple.com/documentation/corebluetooth/cbperipheralmanager/startadvertising(_:))).
  - In the foreground there are 28 bytes in the advertisement, plus 10 bytes in the scan response "usable only for the local name".
  - A 128-bit service UUID takes 16 bytes plus a 2-byte header, which leaves 8 bytes of name in the scan response.
  - Apple calls advertising "best effort".
- **The foreground is required for pairing.** In the background, "the CBAdvertisementDataLocalNameKey advertisement key is ignored" and "all service UUIDs … are placed in a special 'overflow' area; they can be discovered only by an iOS device that is explicitly scanning for them" ([Core Bluetooth Programming Guide, background tasks](https://developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/CoreBluetooth_concepts/CoreBluetoothBackgroundProcessingForIOSApps/PerformingTasksWhileYourAppIsInTheBackground.html)).
  - **Design consequence:** a desktop chooser can find the phone only while DashyHQ is open on screen. The lobby flow below assumes exactly that.
- **Background, with the `bluetooth-peripheral` mode:** "the system wakes up your app to process read, write, and subscription events". Apps that "spend too much time executing in the background can be throttled back by the system or killed" (same guide).
- **Background, without that mode:** "advertising is disabled, and any central trying to access a dynamic characteristic value … receives an error" (same guide). [`CBPeripheralManager`](https://developer.apple.com/documentation/corebluetooth/cbperipheralmanager) says the same: "the contents of its services become disabled when it's in the background or in a suspended state".
- **Whether an open connection and its stream survive backgrounding or a lock is not documented.** **[device] A9, A10.** Separately, the page's JavaScript is suspended in the background whatever Bluetooth does, so the phone sends no input while it is backgrounded. The design treats background as a pause either way ([Lifecycle](#lifecycle)).
- **Permission.** `NSBluetoothAlwaysUsageDescription` "is required if your app uses the device's Bluetooth interface" ([Apple](https://developer.apple.com/documentation/bundleresources/information-property-list/nsbluetoothalwaysusagedescription)). Without it, access fails "and might cause your app to crash" ([Requesting access to protected resources](https://developer.apple.com/documentation/uikit/requesting-access-to-protected-resources)).
  - [`CBManagerAuthorization`](https://developer.apple.com/documentation/corebluetooth/cbmanagerauthorization) is `notDetermined | restricted | denied | allowedAlways`.
  - [`CBManagerState`](https://developer.apple.com/documentation/corebluetooth/cbmanagerstate) is `unknown | resetting | unsupported | unauthorized | poweredOff | poweredOn`.
  - Any state below `poweredOn` "implies that advertising has stopped and that any connected centrals have been disconnected", and powering off "clears the local database; … you must explicitly re-add all services" ([`peripheralManagerDidUpdateState(_:)`](https://developer.apple.com/documentation/corebluetooth/cbperipheralmanagerdelegate/peripheralmanagerdidupdatestate(_:))).
- **The app needs no network once the page is loaded.** The shell keeps "the last good copy" of `/native/config` through a failed fetch (`NativeConfigCache`, `native/ios/Core`; test `testComingBackToTheAppReadsItAgainAndOfflineDoesNotHammer`). So capabilities keep working after the radios go off, as long as the app was online at launch. **[device] B1**

## How it fits together

```
 phone (DashyHQ app)                                     desktop tab (Chrome/Edge)
 ┌───────────────────────────┐                           ┌──────────────────────────────────┐
 │ page: useGameRoom(...)     │                           │ host page (#176 A)               │
 │   GameRoomClient           │                           │   RoomServer + GameHost + game   │
 │     └ local link ──────────┼─ native.ble.* bridge ─┐   │     ▲ admit(hello, link)          │
 │ app: BleServer (Swift)     │◄──────────────────────┘   │   BleHost (Web Bluetooth)         │
 │   CBPeripheralManager      │◄═══════ BLE (GATT) ══════►│     framing, pacing, keepalive    │
 └───────────────────────────┘   no network in the path  └──────────────────────────────────┘
        ▲ only before play: POST /api/rooms/:id/join (the ticket), over any network
```

- **Phone page:** `GameRoomClient` (`packages/web/src/gameRoom.ts`) gets a second link kind. For a
  `local` room it opens a the local link (`nativeLocalLink`) over the native bridge instead of an `RTCPeerConnection`.
  `useGameRoom`'s API, status values and `sendInput` / `sendEvent` stay the same.
- **Phone app:** Swift does the radio work: advertising, GATT, splitting messages into frames,
  joining frames back together, and the newest-wins and in-order queues. The page sends and receives
  **whole messages**, so a 900-byte input is one bridge call, not six.
- **Desktop:** `BleHost` (new, browser-safe, in `@stacks/game-server`) runs the chooser, GATT,
  framing and pacing. Once the phone's hello arrives, it hands a `PlayerLink` to `RoomServer`.
- **RoomServer** gains `admit()`: the same ticket check, seat rules and rate limits as `onOffer`, for
  a link that arrived without signaling. See [SDK changes](#sdk-changes).

## Roles, the chooser and the lobby

**Advertisement (phone, foreground):**

- Service UUIDs: `[STACKS_GAME_SERVICE]`.
- Local name: `DQ` plus the 4-character room code (for example `DQK7RM`), which fits the 8 bytes left.
- Nothing else: no user name and no seat (see [Security and privacy](#security-and-privacy)).

**Desktop chooser.** Inside a click handler:

```ts
navigator.bluetooth.requestDevice({ filters: [{ services: [STACKS_GAME_SERVICE], namePrefix: `DQ${roomCode}` }] })
```

- 128-bit UUID filters are documented: "you may provide either the full Bluetooth UUID or a short 16- or 32-bit form" ([Chrome guide](https://developer.chrome.com/docs/capabilities/bluetooth)).
- Filters match only what is advertised: "If a website filters for a UUID that a nearby device supports but doesn't advertise, that device might not be included in the list" ([spec](https://bluetooth.spec.whatwg.org/)).
- The page sees nothing until the user picks a device.
- **[device] A3:** whether Chrome matches a filter that combines a name in the scan response with a UUID in the advertisement, and which name the chooser shows (the advertised local name, or the phone's own name such as "Dash's iPhone").

**The click flow (a screen and two phones):**

1. The screen (host tab) creates a `local` room (#176 A) and shows the room code and QR, as today.
2. A phone scans the QR or opens the link (online), joins as `gun`, and gets its ticket from `POST /api/rooms/:id/join`. The page calls `native.ble.serve({ name: 'DQ' + code })`. The phone shows "On the screen, click **Add phone** and pick **DQK7RM**", and keeps DashyHQ open.
3. On the screen, the user clicks **Add phone (Bluetooth)**. The chooser opens, they pick the phone, and the page connects.
4. The link opens, the phone sends `hello` (its ticket), the host admits it, and both get `welcome`. Steps 3 and 4 take about 2–5 s. **[device] B3**
5. The second phone (`gun-2`) does steps 2–4 again. **That is one click and one chooser per phone, per game.** The chooser can't be skipped while `getDevices()` is behind a flag.
6. While a phone stays in this page, reconnecting needs no click: `BleHost` keeps the `BluetoothDevice` and calls `gatt.connect()` again ([Lifecycle](#lifecycle)).

The Add-phone button shows only when `navigator.bluetooth` exists and `getAvailability()` is
true. Otherwise Local is hidden, with one line of explanation ([Fallbacks](#fallbacks)).

## Room handoff and identity

- **Room:** the phone learns the room the same way as today: the QR or link (`gunLink`, `#/gun/<roomId>`) or a typed code. The advertisement carries only the room code, so the screen's chooser can filter. It is not a credential.
- **Seat:** after the GATT connection, the phone's first control message is `{ hello: { ticket } }`. `RoomServer.admit()` checks it with exactly the code `onOffer` uses:
  1. `readGameTicket` with the room's key. Forged, or for another room: closed with no reply.
  2. Expired: `refused: 'ticket'`.
  3. `ended`, `full` and `seats` from `GameHost.wouldRefuse`.
  4. The offer rate limits per seat and per person.
  5. `host.connect(player, link)`.
- **Tickets expire after 60 s** (`POST /join`). The phone fetches its ticket when it starts serving, and fetches a new one every 45 s while it waits and is online. **Fully offline phones** (the acceptance test turns Wi-Fi and cellular off after joining) must be added within the ticket's life. See decision **D4** for a longer life in `local` rooms.
- **Resume token (new, local mode only).** A phone with no network can't fetch a fresh ticket to reconnect. So `welcome` over BLE also carries `resume`: an HMAC, made with a random secret held only in the host tab's memory, over `(roomId, seatId, hostEpoch)`.
  - `hello` may carry `{ resume }` instead of a ticket.
  - It is valid **only while the seat is held**: connected, or within its 20 s grace. A seat that has been removed can't come back with it. The API's seat count (the `PLAYER#` record removed by `onPlayerGone`) stays the source of truth.
  - It never leaves the link, and it dies with the tab.
- **Who can check tickets in a browser host** is #176 A's job ([Plugging into #176 part A](#plugging-into-176-part-a)).

## The wire

### GATT service

| UUID | Name | Properties | Direction | Carries |
|---|---|---|---|---|
| `00239a39-136a-4471-a570-af41429ff6f4` | Stacks game service (`STACKS_GAME_SERVICE`) | primary | | |
| `8b463b1a-bdd2-41e2-8ba4-f1aeba57c5af` | `info` | read | phone → desktop | `{ v: 1, app: '1.3.0', mtu: <maximumUpdateValueLength>, code: 'K7RM' }`, JSON, under 100 B |
| `8f87e564-6988-4d15-82ce-d1989a9230ad` | `up` | notify | phone → desktop | frames: input, client events, control |
| `31fb315d-f3ce-4fed-b02e-fa33e2b16386` | `down` | write without response | desktop → phone | frames: snapshots, server events, control |

None of these UUIDs is on the [GATT blocklist](https://github.com/WebBluetoothCG/registries/blob/master/gatt_blocklist.txt),
which blocks HID, firmware-update and FIDO services. Custom UUIDs that aren't listed are allowed.

**The issue's wording needs one correction.** Notifications only go peripheral → central, so snapshots
(desktop → phone) can't be notifications. They are writes without response on `down`.

**Recommended: one framed pair, not one characteristic per channel (decision D2).** Both channels
share `up` and `down`, and a channel tag in each frame tells them apart. The reasons:

- BLE retransmits at the link layer, so a frame handed to the stack arrives, in order, or the connection drops.
- Loss happens in only one place: the **sender's queue**. On the phone, `updateValue` "returns false if … the underlying transmit queue is full", and later `peripheralManagerIsReady(toUpdateSubscribers:)` is called ([`updateValue(_:for:onSubscribedCentrals:)`](https://developer.apple.com/documentation/corebluetooth/cbperipheralmanager/updatevalue(_:for:onsubscribedcentrals:))). On the desktop it is our own write queue.
- So reliability can be done in our sender:
  - **events** wait in a FIFO and are never dropped;
  - **state** has one slot, and a newer message replaces it (newest wins).
- An indication or a write with response costs a round trip per message. Apple's 2017 figures show what that costs: "Write With Response 2.5 · Write Without Response 5.2 … EDL 135" kbps ([WWDC17 session 712 slides](https://devstreaming-cdn.apple.com/videos/wwdc/2017/712jqzhsxoww3zn/712/712_whats_new_in_core_bluetooth.pdf)).
- Every event message carries a sequence number. A gap means the link broke, which is never expected, and is treated as a drop (reconnect, then resume). Within one connection this gives the same "reliable, ordered" promise as WebRTC's `events` channel. **[device] B6** counts gaps.

### Framing

Every notification or write is one frame:

```
byte 0     flags: bits 0-1 channel (0 control, 1 state, 2 event), bit 2 FIRST, bit 3 LAST, bits 4-7 version (0)
bytes 1-2  message seq, u16 little-endian, per channel and direction
bytes 3..  a slice of the message's UTF-8 JSON
```

- **Frame size:**
  - Phone → desktop: `maximumUpdateValueLength`, "the maximum amount of data, in bytes, that the central can receive in a single notification or indication" ([Apple](https://developer.apple.com/documentation/corebluetooth/cbcentral/maximumupdatevaluelength)). The phone also publishes it in `info.mtu`. A longer value is silently cut ("the value parameter truncates accordingly"), so the sender must never exceed it.
  - Desktop → phone: `server.maxWriteWithoutResponseSize` where it exists. It is new in Chrome 160 ([chromestatus 5177569273053184](https://chromestatus.com/feature/5177569273053184); `stable` in the 160 tag's `runtime_enabled_features.json5`) and must be feature-detected. Elsewhere, `info.mtu`.
  - Web Bluetooth can't set or read the MTU or the connection interval. The spec only says the UA uses "the Exchange MTU procedure to negotiate the largest supported MTU". **[device] B2** reports the real values.
- **Reassembly:** each channel has one buffer per direction. A FIRST frame with a new seq throws away any half-built **state** message, since newest wins. A gap in **event** or **control** frames is a broken link. Messages keep the existing limits: 4 KB from the client (`CLIENT_MESSAGE_MAX_BYTES`), and snapshots warn at 1200 B and are never sent over 16 KB.
- **Interleaving:** frames of different channels may interleave. Within one channel, a message's frames go back to back. The sender sends event frames before state frames, and finishes a state message once it has started (so it can't starve).
- **Floor:** if the MTU stays at the default 23 (a 20-byte frame), the link can't carry a game. The host refuses it: the **screen** shows the phone as refused with `link` ("Bluetooth link too slow here; use Peer"), and hangs up. A link that small can't carry the message, so the phone only sees the screen hang up (`away`). iOS negotiates far larger links, so this is not expected in practice.
- **Keepalive:** each side sends a control `{ k: 1 }` when it has sent nothing for 1 s. Silence for 3 s counts as a drop. This catches a suspended phone app even if iOS keeps the radio link up.
- **Fixtures:** `native/protocol/ble-v1.json` holds frame test vectors, run by both the Vitest and XCTest suites, as `v1.json` is today.

### Control messages

| Message | Direction | Meaning |
|---|---|---|
| `{ hello: { ticket } }` or `{ hello: { resume } }` | phone → desktop | first message on `up` after subscribing |
| `{ resume: '<token>' }` | desktop → phone | sent with `welcome`; the phone keeps it in memory |
| `{ refused: 'ticket' \| 'full' \| 'seats' \| 'ended' }` | desktop → phone | final ones then the host disconnects; `ticket` after a resume hello is not final (the phone says hello again with its ticket); `busy` and faults are retried by the host, not sent |
| `{ pause: true }` / `{ pause: false }` | phone → desktop | the app went to the background / came back ([Lifecycle](#lifecycle)) |
| `{ k: 1 }` | both | keepalive |
| `{ bye: true }` | both | a clean close, before disconnecting |

## Throughput and latency against Whee

**Whee's load today** (measured from its code with `JSON.stringify` and realistic values; the numbers are from this spec's investigation):

- **Gun → host input:** `SEND_MS = 16` (`apps/sky-shot/web/src/Gun.tsx`), so about 62 inputs/s. Each carries the latest 8 samples (`MAX_SAMPLES_PER_INPUT`) of `{ t, q[4], r[3], a[3] }` at 4 significant digits.
  - One sample is about 108 B, and one `{ i: … }` message is about **936 B**.
  - That is about **58 KB/s (470 kbps) per phone**.
  - The server takes up to 90 inputs/s (`inputsPerSecond: 90`).
- **Host → gun snapshots:** `TICK_HZ = 60`. A gun's snapshot (no `lat`/`mo`, which only the screen gets) is about **680 B** with 6 targets and 2 guns, more in Training. That is about **40–60 KB/s per phone**.
  - Gun.tsx reads the snapshot only into its HUD, **every 150 ms**.
- **Two phones double both**, and they share the desktop's one radio.

**What the vendors document:**

- Apple's best published GATT figure is **135 kbps** (with Data Length Extension), and 394 kbps for L2CAP with DLE and a 15 ms interval. Both are 2017 hardware ([WWDC17 712 slides](https://devstreaming-cdn.apple.com/videos/wwdc/2017/712jqzhsxoww3zn/712/712_whats_new_in_core_bluetooth.pdf)). The same slides give a "15 ms minimum connection interval" for iOS and macOS.
- **L2CAP isn't an option:** [`publishL2CAPChannel`](https://developer.apple.com/documentation/corebluetooth/cbperipheralmanager/publishl2capchannel(withencryption:)) exists on the phone, but the Web Bluetooth spec has no L2CAP API.
- The central (the desktop OS under Chrome) picks the connection interval. iOS can only hint with [`setDesiredConnectionLatency(_:for:)`](https://developer.apple.com/documentation/corebluetooth/cbperipheralmanager/setdesiredconnectionlatency(_:for:)) ("changes aren't guaranteed"). The app asks for `.low`.
- Apple publishes no MTU number ("the device will request the optimal MTU size", [Accessory Design Guidelines §57.11](https://developer.apple.com/accessories/Accessory-Design-Guidelines.pdf)). We read it at runtime.

**So Whee's JSON as it stands is roughly 3–4× more than documented GATT throughput, in each
direction.** The transport has to adapt. It can do that without changing the game:

1. **Pacing, newest wins (always on).** The phone sends the next input only when the stack has room (`updateValue` true, or after `peripheralManagerIsReady`). A newer input replaces one still waiting. The input rate becomes whatever the link carries.
   - Whee's input always carries the **last 8 samples**, so at ≥13 inputs/s (8 × 13 ≈ 104 samples/s) **no 100 Hz sample is lost**. The cost is latency, not data.
   - The server already keeps "only samples newer than it has seen".
2. **Snapshots to Bluetooth seats are capped** at `localSnapshotHz`, default **15** (decision D3), and paced newest-wins like input. For Whee that is still 2× faster than the gun's HUD reads them. Events (round over, hits, haptics) are never capped or dropped.
3. **If the measured input rate or latency is still poor** (decision D5): a game may add an optional `wire` codec, an encode/decode pair used only on Bluetooth links.
   - For Whee, binary samples with quantized quaternions (about 24 B per sample) and only the newest 2 samples would cut input to about 60 B. That fits easily even at 100/s.
   - It is an addition. A game without a codec keeps working on JSON.

**Expected latency (an estimate to be measured, not a vendor figure):** phone → page is about
2–5 ms of bridge and queueing, plus up to one connection interval of waiting, plus one or two
intervals for a 6-frame message. At a 15–30 ms interval that is about **20–60 ms**, against
WebRTC on the same Wi-Fi. **[device] B4** measures it.

**How it's measured:**

- `BleHost.phones[].stats` gives per seat, once a second: `inputsPerSec` received, `snapshotsPerSec` sent, `dropped` (state messages replaced before sending), `mtu`, and `upBytesPerSec` / `downBytesPerSec`. Round-trip time is the phone's: `useGameRoom`'s `rttMs` (the existing `ping`/`pong` on events), which the phone's page shows.
- Whee's latency panel already shows `gunRtt`. In Local mode it adds the stats line. #176 D records `transport: 'local'` on each shot, so the Range compares modes.

## Several phones

- **One desktop, two phones** (Whee: `gun` and `gun-2`, plus the in-tab `screen` seat, which doesn't use Bluetooth). Each phone is its own GATT connection with its own `BleHost`.
  - The Web Bluetooth spec sets no connection limit.
  - The desktop adapter's limit and how it splits airtime are not documented by any vendor we found. **[device] B5**
- **Per seat:** everything in `GameHost` stays as it is: `maxPlayers`, `maxSeatsPerUser`, and the input and event rate limits. A phone holds one Bluetooth seat. One phone can't serve two seats.
- **Several centrals on one phone** (a second desktop) isn't supported. The phone accepts the first central that subscribes, until `bye` or disconnect. Others get `refused: 'busy'`.
- Pacing is per link, so a slow phone doesn't hold back the other.

## Lifecycle

| What happens | What the link sees | What the seat does |
|---|---|---|
| **App backgrounded**, phone **locked**, or the user switches apps | The app sends `{ pause: true }` from `sceneWillResignActive` (the page's JavaScript stops soon after). If iOS keeps the radio link up (**[device] A9/A10**), keepalives continue from Swift. If not, the link drops | `pause` or drop → `connection.dropped()`, and the **20 s grace** starts. Back within 20 s: `{ pause: false }` (link still up) or a reconnect + `hello { resume }` → the seat is restored (`welcome.rejoined: true`, no `onLeave`/`onJoin`). After 20 s with the link still up (paused) → `onLeave`, `{ over: { reason: 'left' } }` is sent, and the host disconnects: the phone shows "You were away too long". After 20 s with the link **down**, there is nothing to send it on: the seat is let go (`onLeave`), and if the phone is added again its resume is refused and it joins as a new player with its ticket (`onJoin`, `rejoined: false`), or, its ticket expired and no network to fetch one, it is refused |
| **Phone walks out of range** | The supervision timeout fires and `gattserverdisconnected` is raised on the desktop ([Chrome guide](https://developer.chrome.com/docs/capabilities/bluetooth): attributes "are invalidated when a device disconnects") | The grace starts. `BleHost` calls `device.gatt.connect()` again with 0.5→2 s backoff for 20 s (no gesture needed). The phone re-advertises. When the link is back, `hello { resume }` restores the seat |
| **iPhone's Bluetooth address changes** while it is away | Chrome may no longer recognise the device (**[device] A6**) | If reconnecting fails, the screen shows **Reconnect phone** (a click → the chooser, then resume). Still within the 20 s grace |
| **Bluetooth turned off on the phone** | `poweredOff`: "any connected centrals have been disconnected" | Same as out of range. The phone page says "Turn Bluetooth back on" |
| **Desktop tab reloaded or closed** | The phone sees the central disconnect | The room is over: the host *was* that tab (#176 A item 5 marks it `ended` in the API). The phone waits out 20 s, then shows "The screen ended the game". It can't check the API when offline |
| **Desktop tab in the background** | Bluetooth events keep arriving? **[device] A5** | #176 A item 6 keeps the tick going (a Worker) or ends the room clearly. Radio I/O stays on the main thread (`Exposed=Window`) and posts messages to the Worker |
| **Game over** (`room.end`, idle, time) | `{ over }` on the event channel, then `bye`, then disconnect | as today |

**`bluetooth-peripheral` background mode (decision D6):** recommended. It is what lets a short
background or lock keep the link (and so need no reconnect or address match). Without it, iOS
disables the service when the app is suspended, so every background ends in a reconnect. The
`pause` message makes the seat behave the same either way. Only reconnect speed differs.

## Native bridge: the `bluetooth` capability

These are **additions to protocol 1**, as `native/protocol/README.md` requires: "New calls are
additions to protocol 1. Changing a call's meaning needs protocol 2". Pages detect support with
`native.ble.available`: `has('ble.serve')` **and** app 1.3.0 or later. `has` alone is not enough: a
shell built before its handlers land (1.2.x) already lists the calls from the shared protocol table,
and answers them `unsupported`. The app version becomes **1.3.0**. The issue asks for a protocol bump;
decision **D7** explains why this spec recommends against one.

| Call / event | Args → result | Notes |
|---|---|---|
| `ble.status` | `{}` → `{ state: CBManagerState name, authorization: 'notDetermined' \| 'denied' \| 'restricted' \| 'allowed' }` | Never prompts. Makes no `CBPeripheralManager` while authorization is `notDetermined` |
| `ble.requestPermission` | `{}` → `'granted' \| 'denied'` | Creating the manager triggers the iOS prompt. Called from a tap |
| `ble.serve` | `{ name }` → `{ channel }` | Adds the service and advertises `name` (validated `^DQ[A-Z0-9]{4}$`). One per page. Stops when the page goes away |
| event on `channel` | `{ type: 'state', state }`, `{ type: 'connected', mtu }`, `{ type: 'disconnected' }`, `{ type: 'message', ch: 'state' \| 'event' \| 'control', data }`, `{ type: 'stats', … }` | Delivered once per display frame, as motion is. A batch may hold several messages, in order |
| `ble.send` | `{ ch, data }` → `{ queued: true }` | `state` replaces any waiting state message. `event` and `control` are queued in order (a cap of 64 KB, then `failed`) |
| `ble.stop` | `{}` → `{}` | Sends what is still queued (a `leave`, say), then `bye`, then disconnects and stops advertising |

- **Origins: `app`, capability `bluetooth`.** The app answers only for apps whose manifest declares it (decision D8 covers whether it is "sensitive" for review).
- **Purpose string** (Info.plist, one for every app). Proposed wording for the owner to approve: *"Apps you use in DashyHQ can use Bluetooth to connect your phone to a game on a nearby computer."*
- **Swift layout:**
  - `native/ios/Core/Sources/StacksShellCore/BleFraming.swift`: framing, reassembly and queues. Pure, so it is testable on Linux.
  - `native/ios/App/BleServer.swift`: `CBPeripheralManager`, advertising, subscriptions, the transmit-ready loop, `setDesiredConnectionLatency(.low)`, scene lifecycle → `pause`, and keepalive.
  - Writes arrive on `peripheralManager(_:didReceiveWrite:)`. For write-without-response, whether `respond(to:withResult:)` must be called is **[device] B6**. Apple's page only covers writes that want a response ([`didReceiveWrite`](https://developer.apple.com/documentation/corebluetooth/cbperipheralmanagerdelegate/peripheralmanager(_:didreceivewrite:))).
- **Fallbacks** reported to the page. The page then hides Local or explains it, and offers Peer and Server:

| Situation | `native.ble` says | Page shows |
|---|---|---|
| Mobile Safari, or not in the app | `available: false` | "Local needs the DashyHQ app" |
| App older than 1.3.0 | `native.ble.available === false` | "Update DashyHQ to play Local" |
| `bluetooth` not declared by the app | `forbidden` | (a bug: hidden) |
| Permission denied or restricted | `authorization: 'denied'` | "Allow Bluetooth for DashyHQ in Settings" |
| Bluetooth off | `state: 'poweredOff'` | "Turn on Bluetooth" |
| `unsupported` | `state: 'unsupported'` | Local hidden |

## SDK changes

**`@stacks/native`** (the wire is shared with the Swift side, so it lives here):

- `ble-wire`: `STACKS_GAME_SERVICE` and the characteristic UUIDs, the frame codec, `FrameReader` (reassembly, gap check) and `Outbox` (the paced sender: control and event messages in order, one newest-wins state slot). Pure, with no DOM. Tested against `native/protocol/ble-v1.json`.
- `native.ble.{ available, status, requestPermission, serve }`. `serve` returns a handle with `send`, `stop` and `ready`.
- Fakes for demos and tests:
  - `fakeBle()` is a pretend phone peripheral in JS that mirrors the Swift side, for `installFakeNative`.
  - `fakeBluetooth()` is a pretend `navigator.bluetooth`, with the chooser picking the first matching phone or a `choose` callback.
  - The two meet on a radio: `memoryRadio()` in tests, `broadcastRadio(slug)` (a `BroadcastChannel`) across demo tabs.

**`@stacks/game-server`:**

- `RoomServer.admit(hello, link)`:
  - `hello` is `{ ticket }` or `{ resume }`. It returns `{ connection, resume }` or `{ refused }`.
  - The seating half of `onOffer` moves into a private `seat(ticket)`, shared by both paths, so the checks can't drift.
  - `admit` issues and checks resume tokens.
  - When a seat that arrived through `admit` is freed, its link gets `{ over: { reason: 'left' } }` and is closed.
- `LocalLinkHost`: one phone's link, transport-agnostic.
  - It takes a frame transport (`write(frame)`, `onFrame`, `onClose`, `mtu`) and an `admit` function.
  - It handles control messages (`hello`, `resume`, `refused`, `pause`, keepalive, `bye`), the snapshot cap (`snapshotHz`, default 15) and pacing, and keeps `stats`.
  - `@stacks/testing` drives it with a throttled transport.
- `BleHost({ server, roomCode, bluetooth? })`:
  - `addPhone()` must be called from a click. It wraps `requestDevice`, `connect`, `info`, `startNotifications` and a serialized write queue (the [Chrome guide](https://developer.chrome.com/docs/capabilities/bluetooth): "I strongly suggest you manually queue GATT operation requests").
  - After a drop it calls `gatt.connect()` again for 20 s.
  - It also has `phones` (with stats), `subscribe` and `close`.
  - `bluetooth` defaults to `navigator.bluetooth`. Its type is our own structural `BluetoothLike`, so the package needs no DOM typings.
- `bleSupport(bluetooth?): Promise<'ok' | 'no-api' | 'no-adapter'>`.
- An optional `wire` codec in `defineGame` comes only if D5's condition is met.

**`@stacks/web`:**

- In `GameRoomClient`, a room whose `host` is `local` (from #176 A's room record; `JoinResponse.room.host`) uses a **local link** instead of signaling and a peer connection. Today that link is `nativeLocalLink()` over `native.ble`.
  - The link lives as long as the room. It reconnects by itself with the resume token, so a phone with no network never calls the API again after `join`.
  - `GameRoomSnapshot` gains `transport: 'webrtc' | 'local'`.
  - The status flow `connecting → live → ended` is unchanged.
- For the host page:
  - `registerLocalPhones(roomId, phones)` (a registry: `@stacks/web` doesn't depend on `@stacks/game-server`).
  - `useLocalPhones(roomId)` → `{ support, phones, addPhone }`, for the screen's Add-phone button. The tab that hosts the room (the demo today, #176 A's host later) registers its `BleHost`.

**`@stacks/manifest`:**

- `bluetooth` is added to `NATIVE_CAPABILITIES`, and is sensitive (D8: `scripts/pr-paths.mjs`).
- The rule "`gameServer.hosts` including `local` needs `native: ['bluetooth']`" lands with #176 A's `hosts`.

**`@stacks/api`:** `Room` gains an optional `host?: 'server' | 'peer' | 'local'`, as a type only. #176 A fills it in.

**Stand-ins without hardware** (acceptance: "a game can test the local mode with no hardware"):

- `@stacks/demo`:
  - Each room the tab hosts gets a `BleHost` over `fakeBluetooth()` on the app's `broadcastRadio`, registered with `registerLocalPhones`.
  - A phone tab installs `fakeBle()` on the same radio.
  - The real framing, pacing, MTU (default 182) and `localSnapshotHz` run between them, so frame-size and rate bugs show up in the demo.
- `@stacks/testing`:
  - `playGame(game, { transport: 'local', mtu?, linkKbps? })` runs every join through a `LocalLinkHost` and the real frames. `linkKbps` throttles the link, so a test can check that a game survives a slow link (fewer inputs, no lost events).
  - `ann.pause()` / `ann.unpause()` and `ann.outOfRange()` exercise the lifecycle table.

## Plugging into #176 part A

Part A gives a `RoomServer` running in the screen's tab, with a room `host` of `server`, `peer` or
`local`. This feature needs four things from it, and adds nothing else to it:

1. **The host's `RoomServer` must accept a second kind of link.** That is `admit()` above. It doesn't depend on the signaling `PeerFactory`. A `local` room may run with signaling for WebRTC seats as well (a Peer fallback for a phone without the app) or without it; part A decides. The BLE link is added beside it.
2. **The tab can check tickets.** `RoomServer` needs `key()`. **The app's game key must never reach a browser**: it would let the tab forge tickets for any room of the app. Part A should hand the creator's tab a **per-room key** (e.g. `HMAC(gameKey, roomId)`), with tickets for screen-hosted rooms signed with it. This feature works with whatever part A picks, provided the check needs no network on the *phone*. The desktop is online, so even an API call would do.
3. **Room `host: 'local'` on the record and in `JoinResponse.room`**, so the phone's `GameRoomClient` picks the local link (`nativeLocalLink`). Per D4, `POST /join` gives a 5-minute ticket for `local` rooms.
4. **Radio on the main thread.** If part A moves the tick loop into a Worker, `BleHost` stays in the window and passes messages with `postMessage`.

Until part A exists, the SDK PR runs entirely in the demo's in-page host (`packages/demo/src/games.ts`
already runs `RoomServer` in a tab) and in `@stacks/testing`.

## Security and privacy

- **What a nearby device can see in the advertisement:**
  - "a DashyHQ game phone is here" (the service UUID);
  - the 4-character room code, only while DashyHQ is open on that screen.
  - No name, user id, email or seat. The scan response has no room for one anyway.
  - Apple says its devices use a random address "due to privacy concerns" (ADG §57.8, stated for the central role; for the peripheral role, **[device] A6**).
  - Whether the chooser or GATT shows the phone's own name ("Dash's iPhone") is **[device] A3**. If it does, we can't change it (the GAP name belongs to iOS), and the spec says so in the UI copy.
- **Before seating**, any nearby central can connect to a phone that is serving. What it can do:
  - Read `info`, which holds no personal data.
  - Subscribe to `up` and receive the phone's `hello`, which carries **the ticket**. A rogue central can therefore take the ticket. It is signed for **this room, this user and this device, for 60 s** (5 minutes with D4). To use it, the thief must either be picked in the real screen's chooser, or join over WebRTC if the room allows it. Either way they get **that person's own seat** (the ticket names the user and device): they play as that person in this room, and over WebRTC the real phone is pushed off its seat (a newer connection for a seat replaces the older one), which the person sees at once. They can't act as anyone in any other room, or as anyone else in this one. *(Corrected 2026-12-15 after code review of #210; earlier text said "one seat", which understated it.)*
  - The phone serves only one central. If a rogue one subscribes first, the real screen sees `busy`, and the phone shows "Connected to another computer. Stop?". That is denial of service, not access.
- **After seating**, a rogue central can't inject anything into the real game. The game's input arrives only from the screen's own GATT connection to that phone, which a third device can't write into. A rogue *peripheral* (a fake phone) needs a valid ticket and has to be picked in the chooser.
- **On the air:** without pairing, BLE traffic is not encrypted. Someone sniffing nearby could read motion, scores and the roster's **display names**. That is the same information a person standing behind the player sees on the screen.
- **Why the ticket is enough** (decision D9):
  - Seating needs a ticket signed by the API for this user, room and device, checked by the host exactly as for WebRTC (tested).
  - The remaining risks are a nearby rogue device taking the person's own seat in a room they are at (for the ticket's life, or with a **resume token** caught on a reconnect: each admit (resume or ticket) starts a new epoch for the seat; the token before the newest stays good until the newest is used, in case it never reached the phone, and is then good once at most; never past the seat. So a caught token gives at most one replay, which the person sees as being pushed off. The price: a phone whose new token is lost twice in a row, both times before it arrives, falls back to its ticket, and loses the seat only if that has expired with no network), or reading on-screen information.
  - Pairing (`.writeEncryptionRequired`, [`CBAttributePermissions`](https://developer.apple.com/documentation/corebluetooth/cbattributepermissions)) would encrypt the link. But it adds a system pairing dialog on both devices, and Windows and Linux "need to explicitly pair when a read/write fails due to an authentication error" (Chromium `content/browser/bluetooth/README.md`). Just Works pairing also doesn't stop an active attacker.
  - An alternative is a key from the QR (decision D9 option B). The screen's QR carries a one-time key `k` in the URL fragment (never sent to the server). The phone sends its ticket only after the central proves it knows `k`, and both sides could encrypt frames with it (AES-GCM: WebCrypto and CryptoKit). It stops ticket theft and sniffing, but typed room codes then lose Local.
- **No personal data is stored.** Nothing about Bluetooth is saved on either side. The resume token lives in memory only.

## Cost

- **Cloud during play: none.** No Fargate task (#176 A), no TURN and no realtime events. The phone uses the network only for `POST /join` before play.
- **Results** are posted by the screen through the API as in #176. Trusting them is #176 part B.
- **CI:** the iOS app change triggers `ios.yml`'s macOS build (minutes count 10× on the private repo), as for every native change. One release run.
- **Apple:** no new entitlement is expected. `bluetooth-peripheral` is an Info.plist `UIBackgroundModes` value, and nothing in the Core Bluetooth guide ties it to a provisioning capability. The first `ios.yml` release run confirms that signing still passes. App Review is a later release ("App Store readiness"), and it would need the background mode explained.

## Device checks (open until the owner posts results)

These can't be run from a session. Each one is an open item in this spec until the owner posts the
result on #177.

**Kit:**

- An iPhone that runs DashyHQ Test. Please say which model and iOS version.
- A Mac with Chrome 160 or later. Please say the macOS version and Mac model.
- Ideally also a Windows 10/11 PC with Chrome or Edge. Please say the OS build and how Bluetooth is provided (built in or a dongle).

### Stage A: before any code (about 30 minutes)

There is no BLE in DashyHQ yet, so these use a free generic app. On the iPhone, install
**LightBlue** (Punch Through) and create a **virtual peripheral** (its "Virtual Devices" tab). If it
lets you add a custom service, use `00239a39-136a-4471-a570-af41429ff6f4` with one notify
characteristic. On the desktop, open Google's Web Bluetooth samples,
<https://googlechrome.github.io/samples/web-bluetooth/> (for example "Device Info" and
"Notifications"), and `chrome://bluetooth-internals`.

| # | Do | Report |
|---|---|---|
| A1 | Mac + Chrome: open a sample and press its button | Does the chooser open? Chrome version |
| A2 | The first time on that Mac, and once after denying Chrome in System Settings → Privacy & Security → Bluetooth | What macOS and Chrome show in each case |
| A3 | Request with filter `services: ['00239a39-136a-4471-a570-af41429ff6f4']` (the "Device Info" sample takes a service), with LightBlue open on the virtual device | Is the phone listed? **What name is shown**: the virtual device's, or the iPhone's own name? |
| A4 | Connect, start notifications, send a few values from LightBlue. Then press the sample's disconnect and connect again **without** reopening the chooser (some samples have a "reconnect" button) | Values arrive? Reconnect works with no chooser? |
| A5 | While connected and receiving, switch Chrome to another tab for 30 s | Do notifications keep arriving (sample log)? |
| A6 | While connected, walk the phone out of range (or put it in a microwave or metal box) for about 10 s, then bring it back and reconnect from the page | Does `connect()` find it again, or is the chooser needed? |
| A7 | Windows (if available): A1, A3, A4 | Same, plus any Windows prompt or setting needed. OS build |
| A8 | Edge on either OS: A1, A3 | Same |
| A9 | While connected and receiving, **lock** the iPhone for 15 s, then unlock | Does the desktop log a disconnect? Do values resume without reconnecting? |
| A10 | Same as A9 but **switch to another app** for 15 s and for 60 s | Same |

If LightBlue can't advertise a custom service, report A1, A2 and A4 with its default service and
skip A3. A3, A6, A9 and A10 then move to Stage B.

### Stage B: after the iOS release, before Whee turns Local on for everyone (about 30 minutes)

Run in Whee on staging, with Local turned on for the owner only (#176 D, merge plan step 5), using
the latency and stats panel.

| # | Do | Report |
|---|---|---|
| B1 | Open DashyHQ online, join a Local room, then turn **Wi-Fi and cellular off** on the phone. Play Rounds, Range and Training | Whole games work? Anything that fails (a screenshot of any error) |
| B2 | During play | `mtu`, `upBytesPerSec` and `downBytesPerSec`, from the stats line |
| B3 | Time from clicking a phone in the chooser to the phone showing live | Seconds, 3 tries |
| B4 | 2 minutes of Range in Local, then the same in Peer (same Wi-Fi) | `inputsPerSec`, `dropped`, and the phone's `rttMs` (p50/p95) for each mode. The aim feel in a sentence |
| B5 | Two phones, `gun` and `gun-2`, for 2 minutes | B4's numbers per phone. Any disconnects |
| B6 | 10 minutes of play | Event-gap count (should be 0), disconnects |
| B7 | Lock the phone 10 s, then 30 s. Switch apps 10 s, then 30 s | Under 20 s: back in the same seat? Over 20 s: a clean "away too long"? |
| B8 | Bluetooth off on the phone; Bluetooth permission denied (Settings → DashyHQ); Safari and Firefox on the desktop; Mobile Safari on the phone | Local hidden or explained in each case, never broken |

## Decisions for the owner

**Settled 2026-12-14: option (a), the recommendation, for every one of D1–D11.** The list stays
here for the record.

1. **D1 — Desktop support for v1.**
   - **(a, Rec.)** Chrome and Edge on macOS and Windows 10+. Linux, Safari and Firefox get Local hidden with "Local needs Chrome or Edge on Mac or Windows".
   - (b) Also document Linux with `chrome://flags/#enable-experimental-web-platform-features`.
   - (c) macOS only, until A7 passes.
2. **D2 — Channels on the wire.**
   - **(a, Rec.)** One framed `up`/`down` pair: writes without response and notifications, our own newest-wins and in-order queues, and a gap check on events.
   - (b) What the issue sketched: separate characteristics, with events as indications and writes with response. Every reliable message then costs a round trip, which Apple's figures put at about half the throughput or worse.
3. **D3 — Snapshot rate to Bluetooth phones.**
   - **(a, Rec.)** Capped at `localSnapshotHz`, default 15, newest wins. Events are never capped.
   - (b) Full tick rate, paced only by the link.
   - (c) A different default: ___.
4. **D4 — Ticket life for `local` rooms** (an API change in #176 A's `POST /join`).
   - **(a, Rec.)** 5 minutes, so a phone can join, go offline and be added at leisure. The resume token covers reconnects.
   - (b) Keep 60 s. A fully offline phone must then be added within a minute of joining.
5. **D5 — If Stage B shows Local is clearly worse than Peer** (input under about 30/s, or p50 RTT more than 20 ms over Peer).
   - **(a, Rec.)** Add the optional per-game `wire` codec, plus Whee's binary samples (app PR), as a follow-up.
   - (b) Accept it: Local trades latency for "no network".
   - (c) Decide then.
6. **D6 — `bluetooth-peripheral` background mode.**
   - **(a, Rec.)** Yes, so a short lock or app switch keeps the link (fewer reconnects and no address-change risk). It needs an App Review explanation at the public release.
   - (b) No: every background ends in a reconnect.
7. **D7 — Protocol version.**
   - **(a, Rec.)** Additions to protocol 1, app 1.3.0, detected with `native.has('ble.serve')`, as `native/protocol/README.md` requires. Old apps answer `unsupported`, which is the fallback.
   - (b) Protocol 2, as the issue suggested. That forces `minShellVersion` up for every app and gains nothing here.
8. **D8 — How `bluetooth` is declared.**
   - **(a, Rec.)** A manifest `native` capability, **sensitive** (code-owner review when an app adds it), required when `gameServer.hosts` includes `local`.
   - (b) Not sensitive.
   - (c) Implied by `hosts: ['local']`, with no `native` entry.
9. **D9 — Link security.**
   - **(a, Rec.)** Ticket plus resume token, with no pairing or encryption. The risks are written down above: a rogue device nearby could take the ticket and play as that person in this room (pushing their phone off its seat), or read the on-screen information.
   - (b) Add the QR key: mutual proof before the ticket is sent, and AES-GCM frames. Typed codes then lose Local.
   - (c) BLE pairing (encrypted characteristics), with a system dialog on each first connection.
10. **D10 — Purpose string.** Approve *"Apps you use in DashyHQ can use Bluetooth to connect your phone to a game on a nearby computer."*, or give a new wording.
11. **D11 — Order versus #176 part A.**
    - **(a, Rec.)** Build PRs 2–3 (SDK, iOS) in parallel with part A. They are tested in the demo and `@stacks/testing`. Whee turns on Local after part A and #176 D's first steps.
    - (b) Wait for part A to merge first.

## Tests

- **`frames.ts` and `BleFraming.swift`** against the shared `native/protocol/ble-v1.json` vectors:
  - splitting a message at MTU 23, 185 and 512;
  - interleaved channels;
  - a newer state message dropping a half-built one;
  - an event gap → broken link;
  - over-limit messages refused.
- **`RoomServer.admit`:**
  - a forged ticket → closed with no reply;
  - another room's ticket → closed;
  - an expired ticket → `refused: 'ticket'`;
  - `full`, `seats` and `ended`;
  - the shared rate limits;
  - a resume token restores the seat inside the grace, and is refused after `onLeave`, for another seat, or with another host epoch.
  - `onOffer`'s existing tests are unchanged, which proves the refactor kept its behaviour.
- **The paced sender:**
  - at a throttled `linkKbps`, input arrives at the link's rate with the newest message winning, and no event is lost or reordered;
  - `localSnapshotHz` holds.
- **`@stacks/testing`'s BLE mode:** Whee's existing game tests also run with `transport: 'ble'` at a slow link.
- **`@stacks/native`:** `ble.*` against `v1.json` fixtures; `fakeBle`; the fallbacks table.
- **XCTest:** `BleFraming`, and the bridge routing and capability gating for `ble.*`. The radio code itself is covered by Stage B.
- **Demo:** the Whee demo (after #176 D) plays Local with two pretend phones. `verify-app` screenshots cover it.

## Merge plan

1. **Spec PR** (this file, plus a row in `docs/specs/README.md`). `@dashnash` reviews.
2. ~~**Owner step:** answer D1–D11 on #177.~~ Done 2026-12-14: all (a).
3. **Owner step:** run Stage A and post the results on #177. **Needed before step 9**; it no longer blocks steps 4–7.
4. Merge the spec PR once the owner approves it on GitHub. Wait for Deploy.
5. **PR 2: SDK transport** (platform: `@dashnash` review plus the agent-review marker).
   - Covers `packages/native` (`ble-wire`, `native.ble`, `fakeBle`, `fakeBluetooth`), `native/protocol` (calls, plus `ble-v1.json`), the call tables in `native/ios/Core` (`Bridge.swift`; the protocol test requires the app to list exactly the protocol's calls), `packages/game-server` (`admit`, `LocalLinkHost`, `BleHost`), `packages/web` (the local link, `useLocalPhones`), `packages/manifest` (`bluetooth`), `packages/api` (the `host` type), and the `@stacks/demo` and `@stacks/testing` stand-ins.
   - An app build from `main` between PR 2 and PR 3 lists the `ble.*` calls but has no handler for them. They answer `unsupported`, so the page shows its fallback.
   - Docs: `packages/game-server/README.md`, `packages/native/README.md`, `docs/NATIVE_APP_SPEC.md` (a new kit row), and `docs/PLATFORM_SPEC.md` (a `gameServer` row note plus a decision entry).
   - Safe on its own: no app declares `bluetooth`. Wait for Deploy.
6. **PR 3: iOS app** (`native/ios`: `BleServer`, `BleFraming` in Core, the `ble.*` handlers, Info.plist purpose string and background mode, `VERSION` 1.3.0). Platform: `@dashnash` review. `ios.yml` runs Core tests and the simulator build on the PR.
7. **Owner step:** after merge, wait for `ios.yml`'s release run, then install **DashyHQ Test 1.3.0** from TestFlight.
8. **Prerequisite (tracked in #176):** part A, and #176 D steps 1–2 (Whee's mode picker with Server and Peer), merged and deployed.
9. **PR 4: Whee turns on Local** (#176 D; an app PR in `apps/sky-shot/`, with the sensitive `bluetooth` entry, so code-owner review). Local is shown only to the owner until Stage B passes. Wait for Deploy.
10. **Owner step:** run Stage B on staging and post the results on #177 and #176.
11. **PR 5 (small, app):** show Local to everyone. If D5(a) applies, the `wire` codec PRs come first (platform, then app).
12. **Owner step:** the acceptance run on production (Wi-Fi and cellular off, two phones). #177 closes on that evidence.

Every PR says `Part of #177` (not `closes`). Merge one at a time with the merge train
(`.claude/skills/merge-train/SKILL.md`), waiting for each Deploy.

## Acceptance (from the issue) and where each item is checked

| Item | Checked by |
|---|---|
| Spec merged, support matrix cited and device-checked, decisions recorded | Merge plan steps 2–4 |
| A whole Whee game over BLE with Wi-Fi and cellular off | B1, then step 12 |
| Two phones at once | B5 |
| A device without a valid ticket is refused at seating, with a test | `admit` tests (PR 2) |
| Input rate and latency posted and compared with WebRTC | B4, plus #176's comparison |
| Under 20 s away restores the seat; longer ends it cleanly | B7, plus `@stacks/testing` lifecycle tests |
| Without support, Local is hidden or explained | B8, plus fallback tests |
| The demo and `@stacks/testing` stand-ins work with no hardware | PR 2 tests and the Whee demo |
| `npm test`, `typecheck`, `lint`; the iOS build and tests | every PR's CI and `ios.yml` |

## Later (not in this spec)

- Remembered phones with `getDevices()`, once Chrome ships it without a flag.
- A native fast path that streams motion from Swift straight to BLE, skipping the page, if the bridge adds measurable latency.
- An Android app as a peripheral.

## Sources

Fetched 2026-12-14.

**Web:**

- [Web Bluetooth spec (WHATWG)](https://bluetooth.spec.whatwg.org/); the WebBluetoothCG URL now redirects there.
- [Chrome guide](https://developer.chrome.com/docs/capabilities/bluetooth). Last updated 2015, so where it conflicts, chromestatus and Chromium source win.
- [implementation-status.md](https://github.com/WebBluetoothCG/web-bluetooth/blob/main/implementation-status.md).
- chromestatus: [5264933985976320](https://chromestatus.com/feature/5264933985976320), [4797798639730688](https://chromestatus.com/feature/4797798639730688), [5180688812736512](https://chromestatus.com/feature/5180688812736512), [5177569273053184](https://chromestatus.com/feature/5177569273053184), [6439287120723968](https://chromestatus.com/feature/6439287120723968), [6229592081694720](https://chromestatus.com/feature/6229592081694720).
- Chromium source at the 160.0.8195.19 tag: `runtime_enabled_features.json5`, `content_features.cc`, `content/browser/bluetooth/README.md`, `components_google_chrome_strings.grd`.
- [MDN Web Bluetooth API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API) and [`requestDevice`](https://developer.mozilla.org/en-US/docs/Web/API/Bluetooth/requestDevice), with its BCD.
- [GATT blocklist](https://github.com/WebBluetoothCG/registries/blob/master/gatt_blocklist.txt).
- [WebKit](https://webkit.org/standards-positions/) and [Mozilla](https://mozilla.github.io/standards-positions/#web-bluetooth) standards positions.
- [Edge policy](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/defaultwebbluetoothguardsetting).

**Apple:**

- Core Bluetooth reference pages linked inline (read through Apple's documentation JSON).
- [Core Bluetooth Programming Guide (archive)](https://developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/CoreBluetooth_concepts/).
- [Accessory Design Guidelines R32](https://developer.apple.com/accessories/Accessory-Design-Guidelines.pdf). Its connection rules bind accessories connecting to an Apple central, so they are reference only here, where Chrome is the central.
- [WWDC17 712 slides](https://devstreaming-cdn.apple.com/videos/wwdc/2017/712jqzhsxoww3zn/712/712_whats_new_in_core_bluetooth.pdf).
- [Mac privacy settings](https://support.apple.com/guide/mac-help/change-privacy-security-settings-on-mac-mchl211c911f/mac).

**Bluetooth SIG:**

- [Core 6.0, ATT](https://www.bluetooth.com/wp-content/uploads/Files/Specification/HTML/Core-60/out/en/host/attribute-protocol--att-.html): "The maximum length of an attribute value shall be 512 octets."
