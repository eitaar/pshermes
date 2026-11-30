---
status: accepted
---

# ADR-0145: dsh-web-only startup

Status: accepted (2026-11-18). Supersedes the pshermes CLI (`src/startup.js`,
`src/account-cli.js` and the `pshermes` bin) and the launcher-mediated startup they
provided. Amends [ADR-0144](0144-online-account-operations-through-the-management-surface.md)
by striking its CLI-retention clause.

**Partly superseded (2026-11-26) by [ADR-0147](0147-retire-native-model-distribution-and-the-direct-siwc-bridge.md).**
The CLI removal, the dashboard-first startup, and the resolve override's reason for existing
all stand. What no longer holds: the four-state readiness classification, the live dsh
settings-apply path, the apply engine and its generation/hold/activation model, and every
clause below that depends on them. Read this record for the CLI decision; read ADR-0147 for
the current readiness and apply posture.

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
- **First-run configuration publishes from the dashboard** (Tasks 3-4): a
  `POST /api/pshermes/dashboard/setup/publish` route exists exactly for uninitialized and stale mounts. It
  refuses a chatgpt-referencing plan without a stored account, foreign profiles, an
  external Hermes backend, and a plan that fails `validateNativeConfiguration`; it
  writes intent holds before the native publication, raises per-runtime holds, and is
  bidirectionally exclusive with the apply engine through the shared work lease.
  After publish on an uninitialized mount, the Host restart is the operator's step.
- **Ordinary dsh changes apply live; a Host restart is the exception, not the rule**
  ([ADR-0137](0137-central-model-provider-configuration-projection.md) Q29C,
  [ADR-0140](0140-one-startup-lock-instead-of-an-ownership-ledger.md)): dsh's
  `llm-pi-ai` providers and `agent-default-model` default are both volatile, so a model,
  provider or default change is written through the Host's own settings seam and dsh
  re-registers it without a restart; readiness compares the dsh target semantically, so
  bytes dsh serialized itself are not drift, and the replace carries the registry-managed
  providers only — a provider hand-added to the profile, or an unmanaged field inside a
  managed one, survives only on the raw paths, not through the seam. The live write is
  the seam's own success; that the namespace reaches dsh, and that an admission gate
  admits the result, are separate facts. An admission gate installed at boot reads the
  live active slice, so a model added to an already-gated install is admitted as soon as
  its dsh hold clears; an install that booted with no managed dsh model — an
  API-key-only install, for one — has no gate to read that slice, so the live path
  declines the plan and the *first* ChatGPT model added there reports
  `pending-host-restart`: a restart installs the gate, and no hook is fabricated
  mid-apply. dsh streams share the apply's lease, so a stream arriving mid-apply is
  refused rather than answered from the slice being replaced, and a live-applied dsh
  clears its hold only beside the slice activation, so the hold never lags the answer.
  The seam is revision-checked: both namespaces' revisions are read before either write,
  a native edit landing between the two replaces is detected, and a plan whose dsh target
  is not the running profile is refused before anything is written, in the same words
  Setup uses. A resolved replace is not adoption — dsh's adapter logs a route conflict and
  keeps the old registration — so the seam reads back `listProviders` and `listModels`
  and reports `failed`, hold kept, unless the plan's providers and models are served.
  The live path therefore applies while both
  namespaces are projected, the Host offers a settings service, no unadopted raw
  publication is pending, and the install's boot-time gate covers the plan. A Host restart is
  still required for (a) the first Setup publication, (b) any plan whose change involves
  the non-volatile rows — the adapter row, the `pshermes-managed-default` bridges,
  isolate — which falls back to raw publication for the next restart, (c) a Host with no
  settings service, where the same raw fallback applies, (d) a plan that projects
  only one of the two namespaces, which also falls back, and (e) a plan that would need
  a dsh admission gate the Host never installed at boot — that fallback is how the owner
  is told the restart is the thing they are waiting on. Published files are not deferred:
  the live path still publishes every other write — `generated/dsh.env` included — at
  once, and skips only the dsh profile file, which dsh serializes itself. What a published
  dsh credential then reaches is a conjunction, not a consequence: the projection-reading
  override must have been installed at boot, which needs an Active mount and something for it
  to answer from — a managed dsh model, or a projected key; a mount with neither installs no
  override even when Active, and a stale one mounts the admission gate without the projection.
  Neither is retrofitted mid-run. A conflict between the two replaces is refused, and a
  conflict on the second one leaves the first landed: the apply answers `committed`, the
  dashboard reports a partial save rather than a plain refusal. A fallback publication
  stages its next-restart marker, and a further apply while that marker stands keeps the
  raw semantics and the marker, because a live write would clear the restart the owner is
  waiting on. The apply must also have cleared that generation's dsh hold,
  and activated the slice. Missing the first, the published bytes resolve nothing until the
  Host restarts; publication alone always moves nothing. Walks back this record's
  earlier blanket reading that dsh adopts anything only when it loads the projected
  configuration.
  Hermes becomes Active only after its backend restarts. Pi applies at next spawn with a
  prompt-free verification child the projected configuration must load. The setup publish
  route reports per-runtime publication, never restart effects; the Apply route is the one
  that observes Hermes's restart and clears its hold. Amended by
  [the dsh live-apply design](../superpowers/specs/2026-11-19-pshermes-dsh-live-apply.md).
- **A directly started dsh resolves managed keys through the resolve override**
  (Task 5): on an Active mount the plugin replaces dsh's whole `credentials.resolve` chain
  when the install has something for it to answer from at boot — a managed dsh model
  (via the admission path) or a projected key (via its own path) — so a projected name
  answers from the currently active slice (`snapshot.activeFor('dsh')`,
  never the SIWC reference, never a stale mount), a value the owner stored natively
  after mount keeps outranking the projection exactly as it outranked the launcher's
  injected environment, and an unset racing the delegation falls back to the projection
  rather than an ambient shell value. This replaces the launcher's spawn-time env
  injection with an admission-time resolution: stored-value and unset changes become
  visible per resolution within the active slice. The override is installed at boot and
  never retrofitted, so a newly published central key answers only when three things hold
  together — the override was installed at boot, which needs an Active mount plus a managed
  dsh model or a projected key to answer from (a mount with neither installs none, and a
  stale one mounts the admission gate without the projection), the apply cleared the
  generation's dsh hold, and the apply activated the slice. A raw publication instead waits
  for the Host restart, the same adoption boundary injection had.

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
