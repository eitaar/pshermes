---
status: accepted
---

# ADR-0145: dsh-web-only startup

Status: accepted (2026-11-18). Supersedes the pshermes CLI (`src/startup.js`,
`src/account-cli.js` and the `pshermes` bin) and the launcher-mediated startup they
provided. Amends [ADR-0144](0144-online-account-operations-through-the-management-surface.md)
by striking its CLI-retention clause.

## Context

The CLI launcher was the only component that (a) held the startup lock for the dsh
child process via a nonce handover, (b) validated and published the native model
configuration before starting dsh, and (c) injected the projected per-harness
environment — managed API keys, `PSHERMES_MODEL_CONFIG_DIR`, `PSHERMES_AUTH_HELPER` —
into the spawned dsh. A first sign-in for a ChatGPT-referencing install could only
happen through it, but the plugin's `apply()` mount refused to start on a fresh store,
so the CLI had to keep existing just to open the door it had closed.

The owner ruled (2026-11-18): pshermes is a dsh command family, not a product with its
own CLI; `dsh web` direct start is the sole startup path and the dashboard must carry
first-run initialization.

## Decision

- **The CLI is removed.** `startup.js`, `account-cli.js` and the `pshermes` bin are
  deleted. `openOsBrowser` lives as `src/open-browser.js`. `PSHERMES_AUTH_HELPER` is
  derived from the plugin's own installation root (`import.meta.url`) with an
  environment override, and the startup lock is acquire-only: the Host that loaded the
  plugin takes it, and the nonce-adoption path is gone with the launcher.
- **`readinessOf` classifies the install before mounting** (Task 1):
  **Active** — projected bytes are current; **Uninitialized** — no usable published
  state yet: no registry, an unreadable one, or a chatgpt-referencing plan whose
  account is not stored; **Stale** — native files drifted from the projection, held
  by a persisted `startup-drift` hold that keeps admissions refused while the full
  dashboard (including the apply engine and repair) stays mounted for recovery;
  **Validation defect** — the registry itself is unusable; a *relative*
  configuration directory mounts only a diagnostic, read-only Overview, while an
  absolute directory with a broken registry keeps reads and repair available.
  Admissions never mount on a non-active install.
- **First-run configuration publishes from the dashboard** (Tasks 3-4): a
  `POST /api/pshermes/dashboard/setup/publish` route exists exactly for uninitialized and stale mounts. It
  refuses a chatgpt-referencing plan without a stored account, foreign profiles, an
  external Hermes backend, and a plan that fails `validateNativeConfiguration`; it
  writes intent holds before the native publication, raises per-runtime holds, and is
  bidirectionally exclusive with the apply engine through the shared work lease.
  After publish on an uninitialized mount, the Host restart is the operator's step.
- **Active still requires a Host restart for dsh** ([ADR-0137](0137-central-model-provider-configuration-projection.md)
  Q29C, [ADR-0140](0140-one-startup-lock-instead-of-an-ownership-ledger.md)): dsh
  adopts a generation only when it loads the projected configuration, and Hermes
  becomes Active only after its backend restarts. Pi applies at next spawn with a
  prompt-free verification child the projected configuration must load. The setup
  publish route reports per-runtime publication, never restart effects; the Apply
  route is the one that observes Hermes's restart and clears its hold.
- **A directly started dsh resolves managed keys through the resolve override**
  (Task 5): the plugin replaces dsh's whole `credentials.resolve` chain so a projected
  name answers from the generation dsh adopted at startup (`snapshot.activeFor('dsh')`,
  never the SIWC reference, never a stale mount), a value the owner stored natively
  after mount keeps outranking the projection exactly as it outranked the launcher's
  injected environment, and an unset racing the delegation falls back to the projection
  rather than an ambient shell value. This replaces the launcher's spawn-time env
  injection with an admission-time resolution: stored-value and unset changes become
  visible per resolution within one adopted generation, while a newly published central
  key still waits for the Host restart — the same adoption boundary injection had.

Install/start documentation therefore names only: install the two plugin tarballs into
a dsh profile (plugin manager or `pnpm add` local tarball), run `dsh web`, then use the
dashboard: Setup → sign in → generate and publish the configuration → restart the Host
so dsh adopts the generation → **Runtimes → Apply** so Pi and Hermes land their holds.

## Consequences

- ADR-0144's "The CLI forms keep working unchanged" clause is struck; account
  operations run through the dashboard only, under its four standing conditions.
- The bootstrap chicken-and-egg is closed: an uninitialized mount serves the
  dashboard before anything exists, so the first sign-in and first publication have a
  surface to happen on.
- Fail-closed postures are unchanged: missing credentials for enabled providers fail
  preflight ([ADR-0137](0137-central-model-provider-configuration-projection.md) Q25),
  a *relative* configuration directory yields a diagnostic-only Overview with no
  reads or mutations (an absolute one keeps repair available), and relative
  directories never reach file-writing paths.
- Guided-startup, startup-lock and schema tests moved to the readiness state machine
  and the setup route; the CLI contract tests were re-pointed, not lost.
