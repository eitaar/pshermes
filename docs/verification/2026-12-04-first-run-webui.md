# First run through the WebUI alone (#111)

Branch `feat/111-first-run`, stacked on the unmerged bundle commit `cd4ef7f`. Everything ran on
Windows, Node `v24.20.0`, pnpm `12.15.0`, dsh `0.2.2-rc.5`, inside disposable directories only.
No owner profile, credential, or service was touched. Values below are copied from the run that
produced them; secrets and fixture tokens are not reproduced.

## What changed

- The dashboard creates its own store. `POST /api/pshermes/dashboard/setup/initialize` writes
  `models.yml` (`providers.pshermes` loopback row, the signed-in account as `providers.openai`
  with `auth: chatgpt`, no model rows) and `.env` with one generated `LOCAL_INFERENCE` key. The
  port is the one the loopback can bind now; the plan's own first chat model becomes every
  harness default. Nothing is published by this step.
- The Host serves the Local Provider itself. `apply()` starts it on the port the registry declares
  (`packages/pshermes-hermes-adapter/src/local-provider.js`, `packages/pshermes/src/serve.js`,
  which the CLI now shares), publishes the private handle the existing `/api/pshermes/provider/*`
  routes already read, and reports `localProvider: { state: 'listening' | 'failed' }` in the
  overview. A failed bind is reported, never thrown.
- Connections are the registry's providers: a `chatgpt` provider becomes the SIWC connection bound
  to the stored account, an API-key provider brings its adjacent `.env` value. No `provider.yml`
  is read or written; the dashboard's existing add-provider route keeps working through its
  sidecar file beside `provider.yml`.
- Two boot awaits were removed after measuring the hang below: dsh's default-model seed and the
  loopback's first catalog read.

## Boot hang: evidence, root cause, fix

Symptom: with a registry present the Host bound its port (401 on unauthenticated requests) and
never printed `dsh web: http://…?token=`, so the WebUI could not be opened.

An instrumented copy of `apply()` (stage markers plus a 25 s watchdog printing
`process._getActiveHandles()`/`_getActiveRequests()`) ran against a published registry with a
`auth: chatgpt` provider:

```text
[dbg] +2ms lock-opened
[dbg] +892ms start
[dbg] +935ms readiness:active
[dbg] seed:enter true {"provider":"pshermes","model":"openai/gpt-5.1-codex"}
[dbg] seed:row true {}
[dbg] seed:edit-begin
[dbg] WATCHDOG {"handles":["Socket:2","Socket:1","Server:","FSWatcher:","FSWatcher:","FSWatcher:","FSWatcher:","FSWatcher:"],"requests":[]}
```

The last stage before the watchdog is `await seedDshDefault(...)`: the block is inside
`editor.edit(row.entry, …)`, and there are **no pending libuv requests**, so it is a promise that
never settles rather than a stuck socket. dsh's own configuration editor waits for the profile to
settle, and the profile is waiting for the plugin's mount to finish — a cycle that only exists
while `apply()` is running. Readiness, `prepareModelConfiguration` and the loopback start were
already past (935 ms) and are not involved; an isolated run of
`prepareModelConfiguration` → `publishModelConfiguration` → `installLocalProvider` with the same
chatgpt provider and a signed-in store returned `{ state: 'listening' }` in **99 ms**, and
`GET /v1/models` on that loopback answered in 680 ms.

Deferring the same call until after the mount resolves the cycle: the edit completes
(`seed:edit-begin` → `seed:edit-done` → `seeded`) and the profile records
`provider: pshermes, model: openai/gpt-5.1-codex`.

Fixes:

- `index.js`: the seed is scheduled past the mount (`dshSeedDelayMs = 1500`), unref'd, cleared on
  dispose, and its outcome is logged instead of awaited.
- `local-provider-host.js`: the mount's first catalog read is kicked through
  `refreshInBackground(refresh, log)` — never awaited, and bounded by its own 15 s abort signal,
  because that read reaches SIWC and an unreachable account must not hold the boot.

## Boot shapes (live, same profile, disposable `DSH_HOME`)

```powershell
$env:DSH_HOME                  = "C:\Users\<user>\AppData\Local\Temp\psh111-verify\dsh"
$env:PSHERMES_MODEL_CONFIG_DIR = "<case directory>"
$env:HERMES_HOME               = "…\psh111-verify\hermes"
$env:PI_CODING_AGENT_DIR       = "…\psh111-verify\pi"
node C:\Users\<user>\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\lib\bin.js `
  --profile verify --no-open --host 127.0.0.1 --port <port> --trusted-host 127.0.0.1:<port>
```

The profile was installed from a throwaway Git copy of this working tree
(`dsh plugin --profile verify add "git+file:///<copy>#<commit>"`) so the bundle carried the change
without committing to the branch.

| case | URL printed | overview |
| --- | --- | --- |
| no `models.yml` | yes, 19.2 s | `ready: uninitialized`, `registryValid: false`, no `localProvider` |
| `providers.pshermes` only | yes, 16.9 s | `ready: stale`, `registryValid: true`, `localProvider: { state: 'listening' }` |
| `providers.openai { auth: chatgpt }` + copied `.pshermes-auth` | yes, 16.3 s | `ready: stale`, `registryValid: true`, `localProvider: { state: 'listening' }` |

Before the fix, the third case printed nothing for 75 s and was killed by timeout. All three cases
now reach the owner-cookie exchange (303) and an authenticated overview.

## Fresh profile → first reply

Script: a session-local probe (not committed) that boots the disposable profile, drives the
dashboard's owner-authenticated routes, and stands up a fixture Responses upstream in place of the
plan. Full JSON: `flow-observed.json` (session-local). Commands, in order:

1. Fresh boot, no `models.yml`: URL printed in 17.3 s. `GET /api/pshermes/dashboard/overview`
   → `200`, `ready: { state: 'uninitialized' }`, `registryValid: false`, no `localProvider`.
2. `POST /api/pshermes/dashboard/setup/initialize` while signed out → `409`
   `ChatGPT セッションを作成するには、ダッシュボードでログインしてください。`
3. `POST /api/pshermes/dashboard/setup/publish` with no store → `409`
   `Model configuration: registry: cannot read regular configuration file` — the defect reported
   against the bundle mount, reproduced here as the starting point.
4. Sign in. **Simulated**: `createCentralAuth({ directory: <dir>/.pshermes-auth, provider: <fixture> })`
   with `login()`, which stores a token set in the real store the dashboard reads. No OAuth
   round trip happened in this session; the live round trip is the parent's check.
5. `POST setup/initialize` again, now on the live route → `409`
   `The ChatGPT model list is empty or unreachable. Sign in again and retry.` **Expected and
   simulated**: the route reads the plan catalog from `api.openai.com`, which a fixture token
   cannot list. Nothing was written, which is the point of the refusal.
6. `createFirstRunStore({ directory, hermesHome, listModels })` — the shipped function, with the
   plan listing injected (`['openai/gpt-5.1-codex']`). Store: port `54588` (the first free
   loopback port), `defaults` = `openai/gpt-5.1-codex` for pi/hermes/dsh, `models: {}`.
7. `POST setup/publish` → `200 { ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn' }, hostRestartRequired: true }`.
8. Restart the Host. URL printed in 17.1 s; overview `ready: { state: 'active' }`,
   `localProvider: { state: 'listening' }`.
9. `GET /api/pshermes/provider/status` → `connections: ['openai']`, `siwc: 'stored'`. The SIWC
   connection the issue reported as undeclared is declared by the store and bound to the stored
   account.
10. `POST /api/pshermes/provider/connections` with a fixture API-key connection (the dashboard's
    existing add-provider route) → `201 { chatModels: 1, listingFailed: false }`.
11. `GET http://127.0.0.1:54588/v1/models` with the generated inference key → `200`,
    `ids: ['work/chat']`. The catalog is served by the Host's own loopback.
12. `POST /api/pshermes/pi/sessions { model: 'work/chat' }` → `201`; `POST /api/session/prompt` →
    `200 { accepted: true }`; the fixture upstream received exactly one `chat` request and answered
    a complete Responses stream. **One real reply turn through the Host-served loopback, with the
    upstream fixture in place of the plan.**

Simulated in this session: the OAuth round trip (step 4), the plan model listing (steps 5–6), and
the upstream model itself (step 12). Not simulated: the bundle install, the Host boot, the owner
authentication of every route, store creation, publication, the loopback start and its handle, the
SIWC connection derivation, the catalog read and the relay.

## Suites

```text
cd packages/pshermes-hermes-adapter && node --test
 tests 737  pass 702  fail 0  skipped 35
cd packages/pshermes && node --test
 tests 64   pass 64   fail 0
cd packages/pshermes-session && node --test
 tests 11   pass 11   fail 0
cd . && node --test test/packaging.test.js
 tests 6    pass 6    fail 0
```

Baseline before this change was adapter 724 (689 pass, 35 skip). New tests, each failing before
its change:

- `test/first-run.test.js` — store contents (loopback row, chatgpt connection, generated key, port,
  defaults), one key per store, duplicate initialize, empty plan refusal, signed-out refusal,
  duplicate refusal copy, `EADDRINUSE` reported in the overview, the loopback publishing the port
  the native rows name, a restart binding the same port, and `refreshInBackground` kicking the
  mount read with its own budget.
- `test/index-dsh-startup.test.js` — the mount completes while `seedDshDefault` never answers, and
  the seed is still asked for exactly once after the mount (both asserted to fail with the fix
  reverted).
- `test/client.test.js` — the initialize card replaces the publish card when no registry exists,
  its refusal copy is rendered verbatim, and a failed loopback is one card rather than a replaced
  panel.

## Live run: real OAuth, real plan reply (done after the fixture run)

The steps above were re-run with no fixtures, in a disposable `DSH_HOME` and configuration directory
on Windows with dsh `0.2.2-rc.5`, after the owner completed the ChatGPT sign-in in the browser the
dashboard opened.

1. Fresh boot with no registry: the URL printed in 17 s; overview `ready: uninitialized`.
2. `POST setup/initialize` while signed out: `409` sign-in copy, nothing written.
3. Owner sign-in through the dashboard: `auth.state: stored`, one connected registration.
4. `POST setup/initialize` → `200 { ok: true, hostRestartRequired: true }`. The store named
   `openai/gpt-6.2-sol` as every harness default and reserved loopback port 62520.
5. `POST setup/publish` → `200`, `hermes: applied`, `pi: applied-at-next-spawn`. The projected files
   were written into disposable Pi and Hermes directories.
6. Host restart: the URL printed in 16 s and overview reported `localProvider: { state: 'listening' }`.
7. `GET http://127.0.0.1:62520/v1/models` with the generated key → `200` with the real SIWC
   offerings (`openai/gpt-6.2-sol`, `openai/gpt-6.2-astra`, …) and their reasoning levels.
8. One real Responses stream through that loopback completed (`response.created` onward).
9. In the WebUI itself: a new session on `gpt-6.2-sol`, prompt `Reply with exactly: pong`, answer
   `pong` — `完了まで 4秒`, `使用量 22.5K tok`. No hand-written file, no second terminal, no manual
   model row.

Before the second boot fix this same profile printed nothing for 75 s (case 3 of the boot shapes),
so the live run also reproduces the hang the fix removes.

## Open points

- The live OAuth round trip and the real plan reply turn ran afterwards; see the live section above.
  The earlier fixture run stays as the reproducible record of the refusal paths.
- A registry that declares an API-key provider now served by the Host means the CLI-era
  `provider.yml` connections are not read. Owners who keep an external provider set
  `localProviderDirectory`, which leaves that provider untouched.
- Changing `models.yml` providers still takes a Host restart: the loopback's connection set is
  captured at mount, as the external provider's was.
- `dshSeedDelayMs = 1500` is a measured constant; a dsh ready event would replace it.
