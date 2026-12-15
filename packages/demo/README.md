# @stacks/demo

The credential-free demo: your real UI and real API running in the browser on sample data, with a
persona switcher. Every app ships one (`npm run demo -w apps/<slug>`); it is also the pre-merge preview.

```tsx
// apps/<slug>/web/src/demo.tsx
const demo = createDemo({ manifest, routes, personas, seed });
createRoot(el).render(<DemoApp demo={demo}><App /></DemoApp>);
```

- `personas`: `{ email, name, role, blurb?, id? }`, usually one per role. "Sign in" uses the first. A persona's
  id defaults to `fixtureUserId(email)` (from `@stacks/api`): use that for them in seed data. The email
  only names the persona; the app never sees it unless its manifest has `needsEmail`.
- `seed(deps)`: write sample data with `deps.store`. Runs on first load and on Reset.
- Changes persist in localStorage (default key `stacks-demo:<slug>:v2`; `storageKey: false` to disable).
- `demo.signInAs(email | null)`, `demo.reset()` for scripted checks; `demo.html?as=<email>` opens the
  demo signed in as that persona (`<DemoApp startAs>` overrides); `window.__stacksDemo.personas` lists them.
- **Realtime** (module `realtime`): an in-browser Event API that speaks the real protocol, so
  `useChannel` works unchanged; tokens come from the app's real token route, so guards apply. Open
  two demo tabs as different personas (`?as=`) to see events cross between them (`BroadcastChannel`;
  the receiving tab also reloads the shared demo data). `demo.realtime` is the bus (or null).
- **Game rooms** (module `gameServer`): pass `game` (your `defineGame` from `game/server.ts`) in the
  options and rooms run in the page: the tab that creates a room is its server, and players in any
  demo tab of the app reach it with the real signaling and a `BroadcastChannel` in place of WebRTC,
  so `useGameRoom` runs unchanged and two personas can play side by side (`?as=`). Closing or
  reloading the creator's tab ends the room. `gameStartDelayMs` (default 1200) is how long
  "starting" lasts. `demo.games` is the `DemoGames`; `demo.close()` stops everything (tests).
  **Local rooms** (#177): the tab hosting a room also takes phones over a pretend Bluetooth shared
  by the app's demo tabs: `useLocalPhones(roomId)` there (Add phone opens a pretend chooser), and
  `useGameRoom(roomId, { host: 'local' })` in a phone tab runs on a pretend DashyHQ app.
- The persona switcher and Reset live in the account menu ("Demo: try the app as").
- Every app exports `App` and `demoOptions()` from `web/src/demo/setup.ts`; the demo entry and
  `tools/app-conformance` both use it.
