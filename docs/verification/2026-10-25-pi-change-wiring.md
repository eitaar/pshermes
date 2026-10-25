# Pi change-presentation wiring checkpoint

## What is now implemented

- `src/pi-change-evidence.js` — evidence to native shapes: `nativeToolArgs`,
  `changeMeta` (3-line-context hunks, `create`/`update`), `turnChanges`
  (first-before/last-after, revert = zero), `failures`.
- `src/pi-change-extension.js` — loaded only in pshermes-owned Pi children
  (`pi-rpc.js` passes `--extension`). Captures inside the standard write/edit
  operations, bounded to the workspace, 1 MiB per side, 8 MiB per turn.
- `src/projection.js` / `src/pi-runtime.js` — `tool/result` now carries `meta`
  and write/edit calls are recorded with the native argument keys the stock
  client requires (`file_path`, `content`, `old_string`, `new_string`).
- `src/pi-changes-store.js` — bounded per-turn retention keyed by session and
  event sequence (8 MiB encoded cap; refuses rather than truncates).
- `src/pi-changes-service.js` — stores evidence before announcing a
  `workspace/changes` event, serves `summary`/`diff`, delegates every other
  session to the native observer.
- `src/changes-bridge.js` + `dsh-layer.yml` — the official observer is isolated
  into the named realm `pshermes-native-changes`; the bridge republishes it as
  `pshermesNativeChanges`; the adapter provides root `workspaceChanges`.

## Verified

- Unit/integration tests: package suite **201 tests, 195 pass, 0 fail, 6 skipped**
  (5 authenticated browser cases + the opt-in Pi question fixture).
- Real Host activation, `dsh --profile pshermes-poc --port 0 --no-open`:
  no "entries did not activate" warning; `/api/changes.summary` answers 404 for
  unknown evidence (not 500) and `/api/present.host` answers 200. The test Host
  was stopped afterwards.
- Two wiring defects found only by that real launch, both fixed: the bridge row
  needs the same `isolate` entry (otherwise it waits at root forever), and this
  Cordis has no optional inject, so the adapter reads the bridge with
  `ctx.get('pshermesNativeChanges')`.

## Not verified

- A real Pi turn rendering the diff card, `+N -M` summary and stock file/diff
  links in the browser.
- Reload and idle Host restart replay of the same historical evidence.
- Native dsh's own changed-file card still appearing (delegation regression at
  the UI level; the API-level delegation is unit-tested).
- Custom-tool shadowing, permission composition and hostile-filesystem races
  beyond the isolated fixtures.

The live profile configures no Pi model route (`modelRoutes` is absent), so an
end-to-end turn needs either a temporary `--patch` overlay supplying one or a
route selected through the UI. No owner configuration was changed.
