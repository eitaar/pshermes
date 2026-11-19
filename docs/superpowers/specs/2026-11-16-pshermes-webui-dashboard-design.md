# pshermes WebUI dashboard design: online provider/API-key editing and SIWC login

Date: 2026-11-16
Status: draft (awaiting owner approval)

## Intent

Open a pshermes dashboard from the dsh WebUI sidebar and manage installation-wide
configuration there: add providers and API keys, sign in to ChatGPT (SIWC), and see
what is Active or Pending on each runtime, without leaving the WebUI or memorizing CLI
syntax. The owner chose a full single-project build (guidance panel, management API
with Pending, and online SIWC login together) over a staged rollout.

Why now: the research pass (docs/research/2026-11-16-ux-improvement-feasibility.md)
confirmed every placement question already has an answer. ADR-0137 approved the
sidebar entry and the dashboard panel and pre-decided the editing semantics (Pending,
restart boundaries, secret handling). Credential refresh is already online and
serialized, so the only genuinely new contract work is online login/logout and its
generation re-admission.

## Goals

1. A `pshermes` entry in the dsh WebUI sidebar (Plugins-adjacent, ADR-0137 "Dashboard
   placement"), opening a single internal panel with Overview, Providers, Models,
   Runtimes.
2. Provider/API-key addition and editing through the WebUI, writing the canonical
   `models.yml` and adjacent `.env` under ADR-0137's existing rules, with Pending state
   and an explicit apply action.
3. Model registration, editing and per-runtime default changes through the WebUI as
   well (owner decision: the Models tab is an editing surface, not read-only).
4. SIWC login and logout buttons that operate while the WebUI is running.
5. Applied changes become usable in conversations **without a Host restart wherever
   the adapter owns the runtime lifecycle** (owner decision: live re-wiring, not
   next-restart-only): Hermes via a verified backend restart, Pi via verified child
   spawn under the new projection. The dsh harness itself is the physical exception:
   the plugin cannot restart the Host it runs inside, so dsh-native availability stays
   Pending until the next Host restart, stated plainly in the UI.
6. Per-runtime status: Active / Pending / Failed, auth state (redacted), incomplete
   secret writes (Q53), invalid-registry state with an in-UI repair editor (Q49).

## Non-goals

- No separate dashboard HTTP server and no second WebUI (ADR-0137 placement decision).
- No replacement of the stock model picker; Pending status never appears in ModelSelect
  (Q24).
- No automatic restart, no queued restarts, no killing busy work (Q4/Q22).
- No remote-WebUI SIWC support in this slice. Login assumes the browser and the OAuth
   loopback callback reach the Host machine (current local setup). The limitation is
   stated in the UI, not silently ignored.
- No change to refresh mechanics (already online, serialized, fail-closed).
- No permission profiles, approval floors, or sandbox work.
- The `dsh web` one-command launch item is a separate small change (docs fix + a thin
  `.cmd`), not part of this project.

## Constraints

- Public dsh seams only (ADR-0133/0136): `ctx.slots` registration and
  `ctx.connection.fetch.register` routes. No dsh patches, no bundle rewrites, no DOM
  selector hacks for the panel itself.
- Installed dsh is 0.2.2-rc.3; the slots and `main` keyed-panel contracts were verified
  against rc.3 source. Re-verify against the installed version before shipping.
- Secrets never appear in URLs, diffs, logs, or readback (Q45, ADR-0066); responses are
  `no-store`; errors are redacted. The existing `central-auth.js` store stays the only
  writer boundary for credentials; the browser never touches `.pshermes-auth/` or
  `.env` directly.
- WebUI editing is last-writer-wins over YAML edits with no revision history (Q35/Q41).
- Fail-fast startup stands: invalid initial YAML/env keeps the whole dashboard
  unavailable at boot; the Q49 repair editor applies only to a running instance that
  observes invalidity later.
- The existing client test harness keys slot registrations by slot name only
  (`test/client.test.js`), so a second `sidebar.footer.action` or `sidebar.panellist`
  registration would overwrite existing tests' entries. Fixing that harness (key by
  name+id, collect a list) is a prerequisite, not an afterthought.

## Approaches

- **Staged build (panel + guidance first, then management API, then online SIWC).**
  Cheapest feedback per slice, rejected by the owner: the intermediate guidance-only
  panel would be built to be replaced immediately.
- **Full single-project build (chosen).** One design, one contract revision (the new
  ADR), one test pass. The risk of building against unverified seams is mitigated by the
  recon already done against installed dsh source.
- **Separate local management server.** Rejected: contradicts the approved placement
  ("not a separate application"), adds a second trust boundary for secrets, and does
  not solve stopped-ownership on its own.

## Design

### 1. Client half: sidebar entry and panel

Extend the existing browser bundle (`packages/pshermes-hermes-adapter/src/client.js`,
the `window.__ModuleLoader__.load` lazy-CJS form). Add:

- `ctx.slots.inject('sidebar.panellist', ...)` registering `{ id: 'pshermes-dashboard',
  label: () => 'pshermes' }` with an icon component. The ADR-0137 placement names this
  exact slot.
- `ctx.slots.inject('main', ...)` registering the same id as the keyed `main` panel:
  `DashboardPanel`.
- The existing `sidebar.footer.action` harness-rail entry and all current slots stay
  untouched; fresh ids keep unload/reload clean.

Follow the installed Plugins panel registration as the concrete pattern
(`@deepseek-ai/dsh-client-ui-plugin-manager/src/client/index.ts:129-175`). The icon
reuses the existing pshermes brand mark already served at
`/api/pshermes/hermes/brand.svg`.

Whether the dashboard component code lives in `client.js` or a second client module
depends on whether dsh's Client Modules support multiple `exports['./client']`-style
entries per package; if it does not, extend `client.js`. Builder verifies this against
`docs/subsystems/client-modules.md` on the installed dsh.

The panel fetches only through the routes below with `cache: 'no-store'`, the same
way existing client components call `/api/pshermes/...` routes.

### 2. Host half: dashboard routes (new `src/dashboard-service.js`, wired in `index.js`)

All routes are exact-path, method-restricted, JSON, `no-store`, registered with
`ctx.connection.fetch.register` like the existing session routes in
`conversations.js`. Owner trust comes from dsh's connection authentication; if the
installed Plugins panel gates visibility on a remote-access capability, replicate that
gating for the sidebar entry too. Responses never contain credential values.

- `GET /api/pshermes/dashboard/overview` — redacted snapshot: auth status fields only
  (generation, active registration id/label, state), registry validity (Q42/Q47), and
  per-runtime Active/Pending/Failed/incomplete-secret state.
- `POST /api/pshermes/dashboard/providers` — add a provider entry. YAML-first, then the
  `.env` secret (Q51). Validation reuses the existing registry validation and projection
  preparation (`model-configuration.js`). Partial failure reports the Q53 incomplete
  state accurately.
- `POST /api/pshermes/dashboard/providers/:id/secret` — write or retry the secret
  (Q53/Q58: latest-file key-scoped merge, atomic replace, no readback).
- `POST /api/pshermes/dashboard/models` and `POST /api/pshermes/dashboard/models/:id` —
  add or edit a model entry, including per-runtime native mappings and reasoning
  translations, validated under Q11/Q12/Q19/Q20/Q40 before the canonical write.
  Deletion follows Q13/Q17 withdrawal: immediate new-session refusal for that
  runtime/model, native removal at its next verified restart.
- `POST /api/pshermes/dashboard/defaults` — change per-runtime defaults (Q20 validation:
  a default must be eligible for its runtime before the write commits).
- `PUT /api/pshermes/dashboard/registry` — save the repair editor's full registry text;
  accepted only when the whole registry validates (Q49).
- `POST /api/pshermes/dashboard/auth/login` — start SIWC on the Host. The route calls
  `createCentralAuth().login()` through the store transaction; the OAuth URL opens in
  the Host's OS browser exactly as the account CLI does today (no URL in any response
  payload). Consent is an explicit request field. Expiry/uncertain outcomes keep their
  current fail-closed behavior.
- `POST /api/pshermes/dashboard/auth/logout` — same boundary as login.
- `POST /api/pshermes/dashboard/runtimes/:harness/restart` — request an explicit restart
  for a runtime the adapter owns the lifecycle of. Rejected while the runtime is busy
  (Q22). Never queues.

### 3. Pending and admission holds

A pending marker (in the config directory, e.g. `.pshermes-pending.json`) records that
the canonical desired state differs from the last verified Active projection. It is
written by the provider/secret routes and by registry repair, and cleared only by a
verified explicit restart (Q29/Q36: staged generation bound to confirmed successful
native startup).

Admission gates hook the existing preflight points, not new ones:

- Hermes: the existing `authentication()?.preflight()` call sites in `runtime.js`
  (gateway connect and per-prompt) additionally consult the hold state.
- Pi: the existing `admit()` in `pi-runtime.js`.
- dsh: the existing managed-stream admission in `dsh-auth.js`.

Holds follow ADR-0137 exactly: credential-only Pending blocks new sessions and next
turns on the affected runtime (Q65); model-config Pending blocks that runtime's
sends (Q62); in-flight turns always finish (Q30). Refusals surface in the composer
like the existing recovery-required banner, not as silent failures.

Builder-check calls settled as design decisions (my call, owner can override):

- **Drift detection stays out of scope (Q33/Q37 subsystem does not exist yet).**
Q54/Q59's "suspend drift checks while Pending" is trivially satisfied because no
pre-dispatch drift check runs today; this slice implements the Q62 send-block and
the Q65 credential hold only. Building drift detection is a separate project.
- **Hold gates sit at universal admission points, not only the ChatGPT preflight.**
Q65 covers API-key sessions too, and those never pass through
`authentication()?.preflight()`. The hold consult happens at session creation and
turn dispatch (the existing `conversations.js` routes and `dsh-auth.js` admission),
plus the existing ChatGPT preflights unchanged.
- **The restart route publishes the full projection and requires all managed runtimes
idle.** Weaker than Q22 on purpose: `publishModelConfiguration` writes every
runtime's files atomically, so a dashboard restart requires no active turn on any
managed runtime, then publishes the whole plan, then restarts only the requested
backend. Per-runtime pending markers clear independently at each runtime's own
verified activation.

Restart semantics differ per runtime and the UI states this plainly:

- **Hermes**: the adapter owns the backend lifecycle. Apply = hold admissions, stop the
  backend, publish, restart the backend **with an env rebuilt from the current
  `central.environments.hermes`** (the frozen apply-time env must not survive Q65),
  verify startup against the staged generation. New Hermes models become Active and
  selectable immediately after.
- **Pi**: the adapter spawns managed children. Apply re-projects the Pi configuration;
  the next child spawn uses it, and the spawn's verified startup satisfies Q29/Q36 for
  the new generation. The client catalog served from `/api/pshermes/pi/models` reflects
  the new registry immediately, so new Pi sessions select the new models at once.
- **dsh (Host)**: the plugin cannot reproject and restart the dsh Host it is running
  inside. dsh-native model/provider availability stays Pending until the next Host
  restart; the dashboard shows that state and the exact CLI command, and never claims
  the change is active.

### 3b. Live re-wiring of the running Host plugin

`index.js` currently freezes the prepared central configuration in apply-time closures:
the conversation catalog (`routeFor`, `/api/pshermes/<harness>/models`), the mount()
model lookup, the dsh-adapter `models` list, and the Pi spawn environment. The design
refactors these closures to read from a single refreshable snapshot object. The apply
engine recomputes `prepareModelConfiguration` from the canonical registry and swaps
the snapshot atomically after the per-runtime verified apply above. Q15/Q24 stay
intact: a model enters the selectable catalog only when its runtime's application is
verified Active, never merely from the desired registry.

### 4. Online SIWC login and re-admission

Today login/logout swap the credential `generation`, and every authority opened at
runtime start pins `{ generation, registrationId }`; a mismatch fails with
`adoption-required`. The design keeps that mechanism and adds re-binding at admission:

- The login route runs the OAuth flow and the store transaction while the WebUI is up.
- In-flight turns finish on the old registration (no cancellation; Q30-style).
- Managed ChatGPT-route sessions are held at their next admission until their
  authority re-binds: Pi re-opens its authority per `admit()` already; dsh/Hermes
  re-open on `adoption-required` at the next admission instead of failing the turn.
  No Host restart is involved.
- Logout holds the same way and next admissions surface `login-required`.
- Uncertain refresh still blocks everything until explicit re-login, unchanged.

### 5. ADR-0144: online account operations through the management surface

A new ADR supersedes the stopped-ownership clauses of `docs/central-authentication.md`
for WebUI-initiated operations: login/logout/status are permitted while running when
(i) requested through the owner-authenticated dashboard routes with explicit consent,
(ii) serialized through the auth store transaction, (iii) affected sessions are held at
next admission until re-bound, and (iv) uncertain outcomes remain fail-closed. CLI forms
keep working unchanged. `docs/central-authentication.md` is rewritten to match, which
also fixes its known drift (missing stop-exclusivity in code, the broken
`pshermes --config-dir ... auth` argument order in `docs/install.md:78-79`).

### 6. Tests

- `test/client.test.js`: slot registration map keyed by name+id, list-valued; existing
  registrations still assert; dashboard and rail entries coexist.
- `test/client-browser.test.js`: sidebar entry visible, panel opens, buttons render
  both expanded and collapsed.
- New `test/dashboard-service.test.js`: route validation, redaction, YAML-first partial
  state (Q51/Q53), repair-save gating (Q49), model-edit validation (Q20/Q40),
  withdrawal admission refusal (Q17), restart-while-busy refusal (Q22), dsh
  Host-restart guidance path.
- New pending-hold and re-wiring tests: credential-only and model-config holds at each
  admission point (Q62/Q65), full-idle requirement for the restart route, hold survival
  across retries, in-flight completion, snapshot swap visible to the client catalog,
  Pi spawn env updated after apply, Hermes backend env rebuilt (not reused) on
  restart. No drift-detection tests: that subsystem is out of scope.
- Extend the central-auth tests: online login while sessions are admitted, re-bind at
  next admission, in-flight turn completion, logout holds. Reuse the existing fake SIWC
  provider fixtures; no real account, no paid inference in tests.

### 7. Verification

- Package test suite green (existing plus new).
- Browser acceptance in a disposable profile with a fake auth store: panel opens from
  the sidebar, provider add produces Pending, hold banners appear, login flow runs
  against the fake provider.
- One real login round trip and one real provider add on the live installation at the
  end, executed by the owner with prior review, because they touch a real account and
  real keys.

## Open items for the builder

- Confirm whether dsh Client Modules allow a second client entry per package or the
  dashboard must extend `client.js`.
- Verify the `sidebar.panellist` icon contract (props, sizing) on installed rc.3.
- Verify remote-access gating pattern for panel visibility, if dsh ships one.
- Pin down Pi re-projection mechanics (idle-child exit vs spawn-time) before writing
  the restart wording.

## Open items for the owner

Both builder-check questions were answered by the owner on 2026-11-16:

1. **In-place refresh: yes, live re-wiring.** Applied providers/models must be usable
   without a Host restart wherever the adapter owns it (Hermes/Pi). The dsh-harness
   boundary (next Host restart) is a physical limit, not a scope cut, and the UI
   states it.
2. **Models tab: editing surface.** Model add/edit/delete and per-runtime default
   changes are in scope, with Q11/Q12/Q19/Q20/Q40/Q13/Q17 semantics.
