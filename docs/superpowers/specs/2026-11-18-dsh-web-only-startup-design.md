# pshermes design: dsh-web-only installation and startup (remove the pshermes CLI)

Date: 2026-11-18
Status: draft (awaiting owner approval)

## Intent

Make pshermes a pure dsh plugin suite: no `pshermes` CLI binary, no launcher process.
Installation, ChatGPT sign-in, model configuration, and startup happen through `dsh web`
alone. The owner replaces `${env:PSHERMES}` flows in README.ja with: install the plugin
from dsh's plugin manager (local tarball or marketplace), start the Host with `dsh web`,
and do everything else in the dashboard panel that already exists.

Why now: the fix-28 session removed the last assumed need for a pre-Host CLI login. The
recon pass (scout-dsh-plugin-mechanics.md) confirmed: (a) dsh's plugin manager installs
bundles into a profile and appends `dsh.profile.bundles` itself; (b) the dashboard's
login route already opens the OS browser from inside the Host; (c) the plugin already
takes the startup lock itself when loaded by a non-pshermes-launched dsh
(`src/index.js:37-46`); (d) the apply engine already owns every publish activation that
the CLI used to pre-do: Hermes owner-restart, Pi next-spawn, dsh `pending-host-restart`
hold. The CLI's remaining distinct contribution is only the fail-fast startup argument
"native files must already be projected and identical before the Host loads pshermes".

## Goals

1. `dsh web` starts the Host with pshermes loaded in one of three states — Active
   (projected, as today), **Uninitialized** (no `modelRegistryDir` config), or
   **Stale** (projected once, native files have drifted) — and every state serves the
   dashboard.
2. From an Uninitialized state the dashboard offers an initialization flow: sign in
   (only when the registry routes models to a ChatGPT provider), generate + publish
   configuration, and clear the holds — without any CLI.
3. Same acceptance posture as today: no turn runs on unapplied configuration, no
   silent fallback, inspection always available.
4. DELETE `src/startup.js`, `src/account-cli.js`, the `pshermes` bin entry; move
   `openOsBrowser` into an internal module; update README.md / README.ja.md install
   sections and ADR-0144 / central-authentication.md CLI references.

## Non-goals

- No marketplace catalog listing of pshermes in dshmarket/shop shop categories —
  local tarball install via dsh's plugin manager is sufficient for this slice.
- No auto-CRUD of profile `cordis.patch.yml` from inside the Host: pshermes ships its
  `dsh-layer.yml` with the plugin as it does today.
- No change to the pending-holds generation contract, the admission pin contract, or
  the apply engine's lease/verification model.
- No remote-WebUI SIWC sign-in window change.
- No support for uninstalling pshermes without a Host restart; the install-time
  awareness of `cordis.patch.yml` manipulation beyond initialization stays as a
  restart-required action.

## Constraints

1. dsh 0.2.2-rc.3 is the only target; `dsh` profile/launch contract stays fixed
   (`D/lib/bin.js` receives `--profile web`; no `--stopped`-equivalent).
2. dsh's public seams are bounded (`ctx.connection.fetch.register` as exact route,
   gateway server, etc.); the slice may not invent new host APIs.
3. No plugin may assume it can restart the dsh Host programmatically; the dsh
   `pending-host-restart` hold + manual restart flow stays the model, and HMR-based
   patch reload success only unblocks the next startup path: it does not decide
   Active catalog (ADR-0137 Q29 still gates Active on restart).
4. The auth store bootstrap remains fail-closed: an empty store directory tests as
   `signed-out`; `login-required` on admission; fresh-store initialization on mkdir
   only (`central-auth-store.js` `mayInitialize`). No code may initialize the store
   by writing a file directly.
5. The fresh-store CLI bootstrap (`pshermes auth login`) is deleted with the CLI; the
   dashboard login has to be reachable while the Host runs in the Uninitialized
   state — otherwise the egg-and-chicken kills the install path.
6. One pshermes per configuration directory stays (startup lock); the plugin takes
   it by itself (`acquire()` path); the launcher-nonce adoption path
   (`adopt(inherited)`) along with `PSHERMES_STARTUP_LOCK_NONCE` is dead code after
   this slice and must be removed with tests updated.
7. Existing test doubles of `startup.js` (guarded-startup, some startup-lock tests)
   must be ported to Uninitialized-mode tests rather than deleted wholesale.

## Context: what becomes of the CLI's function at startup

1. `runPreflight` in `src/startup.js:29-53` — preflight validation (registry + native
   schema check via installed Pi), the fail-fast error claims "use the pshermes startup
   command with stopped runtimes" (`src/index.js:53-54` reproduces this wording).
2. `startup.js:44-51` — dsh spawn with merged environment (`PSHERMES_MODEL_CONFIG_DIR`,
   `PSHERMES_AUTH_HELPER`, managed-key scrubbing). After the slice: the plugin reads
   `config.modelRegistryDir` from the profile patch exactly as today; new requirement —
   `PSHERMES_AUTH_HELPER` environmental inheritance no longer comes from a launcher
   parent: index.js must derive helper path from the plugin's own installation root.
3. Held-lock nonce passing (`startup.js` snapshot findings; index.js lock adoption).
4. First-ever-publish serialized writes with git-atomic rename
   (`publishModelConfiguration`). Must run inside the Host in the initialization flow.

## Design

### 1. Runtime states (new `src/readiness.js`)

A small function classifies the plugin environment at `apply()`. Classification is value-based, not state-machine-internal:

- Active: `prepareModelConfiguration` succeeds, every `writes[].content === .before`, and any chatgpt provider requirement is `stored` or not required.
- Uninitialized: `modelRegistryDir` unset, or `models.yml` absent/unreadable.
- Stale: `prepareModelConfiguration` succeeds and some `writes[].content !== .before`.
- Validation: `prepareModelConfiguration` throws (invalid registry, missing `.env` secret).

Behavior per state:

- **Active**: current behavior, byte-identical.
- **Uninitialized**: mount the dashboard service (it already works without an authority)
  and the UI state banner; route registration for model selection and admission guards
  stays **disabled**; present the Setup tab. The plugin takes the startup lock itself.
- **Stale**: same as Active for inspection, but admission is **held** by a dedicated
  `'startup-drift'` hold kind raised during mount, with the existing
  `pending-holds.json` write so it survives restarts. Raising the hold requires the
  same serialized writer discipline as existing holds; mapping `Stale` → Existing
  `model` hold was REJECTED (slot metadata would lie).
- **Validation**: Uninitialized-mode mount + dashboard banner showing the sanitized
  defect text (message already redacted through existing defect channel); no writes.

Note: each state MUST be fully testable without a real dsh binary.

### 2. Context: preparation of an initialization / "Setup" flow (dashboard)

- New component in `client.js` (same file, same style): shown when `overview.ready.state`
  is `uninitialized` or `stale`; offers exactly two actions: **Generate configuration**
  and (when registry routes any model to a ChatGPT provider) **Sign in first** —
  otherwise Generate is enabled immediately.
- Host: the dashboard service grows one new route (exact-path POST, consistent with the existing route family):
  - `POST /setup/publish` — requires (a) chatgpt provider signatures already `stored`
    when present, (b) Hermes not running externally (`discoverBackend()`).
    Executes `publishModelConfiguration(prepareModelConfiguration())` and reports
    per-runtime outcomes identical to the engine's apply packet:
    `'applied'` | `'applied-at-next-spawn'` | `'confirmed'`, plus a boolean
    `hostRestartRequired=true` constant, because dsh config facts land via the same
    staging mechanism as existing applies (and `pending-host-restart` remains held).

The apply-engine exists and stays the sole path for publishing while running. The new
setup route creates the FIRST publish from the Uninitialized state, directly calling
`publishModelConfiguration` **inside the same serialized writer lock as
`setPending`/`clearPending`** (same pattern ADR-021 uses). It does not create a
second publish path: after the first publish, the existing `POST /apply` continues.

- Rationale for a separate route instead of reusing `/apply`: `requestApply()` refuses
  non-idle runtimes and a suite mount-lease precondition; an uninitialized Host has
  runtimes that are not mounted, and its first publish must skip the Hermes-restart
  step of the engine (there is nothing to restart). This keeps the idle contract
  honest instead of faking idle.

### 3. Sign-in inside Uninitialized

`openHostAdmissions` currently assumes `binding()` succeeds. With a fresh store, that
call throws `login-required`. `openHostAdmissions` gains a `mounted: false` host
fallback so apply() can mount without crashing. The dashboard `auth/login` route
already works independently; no change to its contract.

The dsh authentication hook and focus-path binding (`installDshAuthentication`)
register only in the Active state (unchanged).

### 4. Lock handling

- `openStartupLock` pinning: `acquire()` releases on `ctx.effect` teardown (today).
- DELETE `startupLock.adopt` path + `PSHERMES_STARTUP_LOCK_NONCE` env + tests thereof.
  The plugin now always owns its startup lock.

### 5. Removing CLI scaffolding

- DELETE `src/startup.js`, all `bin` entries in `package.json` (`pshermes`).
- `openOsBrowser` moves to a new tiny module `src/open-browser.js` with the same
  behavior (`url.dll,FileProtocolHandler`). `dashboard-service.js` stops importing
  from `account-cli.js`.
- DELETE `src/account-cli.js` (whole file).
- `native-model-validation.js` and `model-configuration.js` stay; they become
  dashboard-published (setup publish) dependencies. The startup preflight semantic
  (validate native schema before first publish) moves into the setup route's publish
  precondition (`validateNativeConfiguration` call before writing), preserving the
  fail-fast idea without a CLI.
- `guarded-startup`/`startup-lock` tests port to the readiness state machine and the
  setup publish route.

### 6. Docs & ADR updates

- README.md / README.ja.md: Install section rewrites to (a) install via dsh plugin
  manager (local tarball path), (b) `dsh web`, (c) configure models.yml via the
  dashboard, (d) sign in in the dashboard.
- New ADR-0145 (`dsh-web-only startup`): records that the CLI is removed, states the
  three mount states, holds the line that Active still requires a Host restart for
  dsh adoption, notes that plugin-manager-assisted install operated.
- ADR-0144: strikes the CLI retention clause and points setup operations to the
  dashboard only.
- `docs/central-authentication.md`: sign-in steps become dashboard-only; keep CLI
  documentation removed (this is the file whose Q49 context already had CLI
  commands listed at lines 20-24).

### 7. Answers to remaining review questions raised during design (owner asked)

- **Q: Is bootstrapping an empty profile from scratch covered?** The slice adds a
  disposable-profile browser acceptance test (`verify-static-ui-prototype` /
  `open-isolated-siwc-pr-preview` skills) that installs the tarball via the plugin
  manager trail and asserts the full flow. This was prepared as issue #90 coverage,
  and this slice consumes that harness. (If the harness doesn't yet install a
  tarball, the test installs it via `pnpm add` directly + writes the profile
  package.json row — plugin-manager UI automation is not required for the
  contract.)
- **Q: What if a stale-code crash leaves a half-published state?** Same answer as
  today's apply engine: the ownership.json marker + holding stays; UI shows Pending.

## Tests

- Unit: readiness states matrix (4); lock acquire-only; no-adopt path removed.
- Route tests: setup/publish sequence (pre-stored chatgpt required → published; fresh
  Hermes running externally → 409; publish-per-runtime outcomes map existing
  apply page values; `hostRestartRequired: true`).
- Component tests: Setup tab visible per state, sign-in CTA copy, banner for
  validation defects (already redacted).
- Existing suite: all `startup.test.js`-era tests remain as behavior tests of the
  new route + readiness code with tests ported, none deleted silently.

## Verification

1. Fresh disposable profile: install tarball from local path (simulating plugin
   manager), start dsh web with no modelRegistryDir config → Setup visible; sign in
   via dashboard, write models via dashboard, first publish → adapters/harnesses
   come Active after the restarts their contracts require.
2. Drift simulation: while Active, externally edit Hermes config.yaml → restart
   Host → banner shows Stale with `.pshermes-pending.json` `startup-drift` hold.
3. Full test suite > 1085 tests at parity or better, skips kept honest.

## Open items for the builder

- Confirm PSHERMES_AUTH_HELPER's derivation from `import.meta.url` on the deployed
  platform (the helper path flows into Hermes config; it must not point at a worktree).
- Decide the exact dashboard `state` representation for `ready.state` — new overview
  field vs. reusing `pending` packet — during implementation planning.

## Open items for the owner

- Approve deleting the CLI retention sentence in ADR-0144.
- Confirm README.ja reveal: the doc change covers only pshermes CLI commands, not
  dsh's own CLI commands (`dsh web` usage itself).
