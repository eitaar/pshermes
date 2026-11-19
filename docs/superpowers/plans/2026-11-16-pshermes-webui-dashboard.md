# pshermes WebUI Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pshermes dashboard inside the dsh WebUI (sidebar entry + panel) that adds providers/API keys and models online, signs in to ChatGPT while running, and applies changes live for Hermes/Pi.

**Architecture:** Three layers: a pure canonical-registry editing module (`dashboard-registry.js`) writing `models.yml`/`.env` under ADR-0137 rules and raising pending holds; a hold engine (`pending-holds.js`) consulted at existing admission points; an apply engine that publishes the projection and re-wires the running Host plugin through a refreshable configuration snapshot. A new `dashboard-service.js` exposes owner-authenticated Host routes; `client.js` adds the `sidebar.panellist` + keyed `main` panel. Online SIWC login goes through the existing `central-auth.js` store transaction, with re-admission at the next admission boundary (ADR-0144).

**Tech Stack:** Plain JS (no build step) for the client bundle; Node test runner (`node:test`) + existing fixture patterns; `yaml` (already a dependency) for registry editing; `openid-client` (existing) for SIWC.

**Spec:** `docs/superpowers/specs/2026-11-16-pshermes-webui-dashboard-design.md` — the plan argues from this spec; executors read both.

## Global Constraints

- Public dsh seams only: `ctx.slots`, `ctx.connection.fetch.register`. No dsh patches, no DOM hacks for the panel.
- Installed dsh is 0.2.2-rc.3; re-verify slot/panel contracts against it before Task 13.
- Secrets never in URLs, logs, diffs, or readback; all dashboard responses `no-store`; errors redacted.
- `.pshermes-auth/` writes only through `central-auth.js`; `.env` writes only through the Q58 key-scoped atomic merge.
- Q65: credential-only Pending blocks new sessions and next turns on affected runtimes; in-flight turns always finish.
- Apply requires no active turn on any managed runtime (stronger than Q22 on purpose); never queues.
- Drift detection (Q33) is out of scope; only the Q62 send-block and Q65 holds are implemented.
- Q15/Q24: a model enters the selectable catalog only after its runtime's application is verified Active.
- ADR-0137 semantics are copied verbatim from the spec where a task needs them; when in doubt, read the ADR.
- Test commands run from `packages/pshermes-hermes-adapter`: `node --test test/<file>.js`.
- Japanese UI copy in the client (match existing client.js style); English everywhere else (match repo style).

## Review Focus

1. **Secret readback**: any overview/error/exception path that could echo `.env` values or tokens. Expected: responses carry only ids/labels/states. Test: Task 12 plants a real-looking secret and token and asserts every route's stringified response contains neither; Task 4 asserts `addProvider`/`writeProviderSecret` return values never contain the secret.
2. **Apply while a turn runs**: `requestApply` during an active managed turn must refuse with a clear error, never queue or cancel. Test: Task 9 `refuses apply while a managed turn is running`.
3. **Incomplete provider (YAML-first, secret never written)**: registry contains an enabled provider with an absent secret. Expected: `readDashboardState` shows it incomplete (Q53), the affected runtimes are held from the write onward (Q65), the UI never calls it Active, and the next Host boot fails preflight (existing fail-fast behavior). Tests: Task 4 `addProvider without secret leaves a visible incomplete state`; Task 3 raise-hold-on-write tests.
4. **Login during an in-flight turn**: generation swaps mid-turn. Expected: the turn finishes on the old registration (no cancellation path exists); the next admission re-binds instead of failing with `adoption-required`. Test: Task 11 `authority re-binds on adoption-required at the next admission`.
5. **External edit while the Host runs, then applying**: publish re-reads inputs and refuses on mid-flight change (Q35 last-writer-wins; no clobbering). Test: Task 9 `publish refusal surfaces as failed with pending intact`.

---

### Task 1: Multi-registration slot test harness

**Files:**
- Modify: `packages/pshermes-hermes-adapter/test/client.test.js` (the `load()` harness, `registrations` Map)

**Interfaces:**
- Produces: the harness `slots.register(options, component)` keeps every registration, keyed by `${options.name}:${options.id ?? options.key ?? ''}`. Later tasks read registrations via this composite key (e.g. `sidebar.panellist:pshermes-dashboard`).

- [ ] **Step 1: Write the failing tests**

In `test/client.test.js`: (a) registering two `sidebar.footer.action` entries with different ids yields two distinct entries; (b) existing assertions still resolve with composite keys.

- [ ] **Step 2: Run to verify failure**

Run: `node --test test/client.test.js` — Expected: FAIL, composite-key entries not found.

- [ ] **Step 3: Change `register` in `load()`**

`registrations.set(`${options.name}:${options.id ?? options.key ?? ''}`, { ...options, component })`; update existing assertions' keys to the composite form.

- [ ] **Step 4: Run to verify pass** — `node --test test/client.test.js` PASS (no behavior change).

- [ ] **Step 5: Commit** — `test: support multiple slot registrations per slot name`

### Task 2: Export registry-draft validation

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/model-configuration.js`
- Test: `packages/pshermes-hermes-adapter/test/dashboard-registry.test.js` (new)

**Interfaces:**
- Produces: `export function validateRegistryDraft(registry, secrets)` — the existing internal `validateRegistry(registry, secrets)` re-exported under a public name (same input shape it consumes today; returns entries or throws defect errors). Later tasks rely on this exact name.
- Produces: `export function parseRegistryDocument(source)` — thin wrapper over the file's existing `yamlDocument(source, 'registry')` returning a `yaml` Document, for comment-preserving edits.

- [ ] **Step 1: Write the failing test** — `validateRegistryDraft` rejects a registry whose per-runtime default is ineligible for that runtime (Q20) with the existing defect error; accepts the current valid fixture (reuse a fixture under `test/fixtures` if present, else a minimal inline registry mirroring `docs/central-model-configuration.md`); `parseRegistryDocument` round-trips a small document preserving comments.
- [ ] **Step 2: Run to verify failure** — `node --test test/dashboard-registry.test.js` FAIL (no such exports).
- [ ] **Step 3: Add the re-exports** — one-liners; no behavior change.
- [ ] **Step 4: Run to verify pass** — new test PASS; `node --test test/model-configuration.test.js` PASS.
- [ ] **Step 5: Commit** — `feat: export registry draft validation`

### Task 3: Pending holds engine (Q62/Q65)

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/pending-holds.js`
- Test: `packages/pshermes-hermes-adapter/test/pending-holds.test.js`

**Interfaces:**
- Produces (file `<directory>/.pshermes-pending.json`, tmp+rename, `0o600`):
  - `async readPending(directory)` → `{ version: 1, holds: { hermes: 'none'|'credential'|'model', pi: ..., dsh: ... } }`; missing file reads all-none; corrupt JSON is a defect error (fail closed).
  - `async setPending(directory, harness, kind)` — raises only: `'none' → 'credential'|'model'`, `'credential' → 'model'`; never lowers.
  - `async clearPending(directory, harness)` — called only after verified activation (apply engine / Pi spawn hook).
  - `admissionHoldMessage(holds, harness)` → `undefined | { kind, message }`; Japanese composer-facing copy: credential — 「キー変更の適用待ちです。ダッシュボードで適用してください」, model — 「モデル構成の適用待ちです」.

- [ ] **Step 1: Write failing tests** — set/raise/clear semantics (lowering rejected or ignored per "raises only": assert `setPending(dir, 'hermes', 'credential')` after `'model'` leaves `'model'`); corrupt JSON rejects; missing file all-none; unaffected harness gets `undefined`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS. **Step 5: Commit** — `feat: pending holds engine`

### Task 4: Provider add and secret write (Q51/Q53/Q58)

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/dashboard-registry.js`
- Test: `test/dashboard-registry.test.js`

**Interfaces:**
- Consumes: `validateRegistryDraft`, `parseRegistryDocument` (Task 2); `setPending` (Task 3).
- Produces:
  - `async addProvider(directory, provider)` → `{ ok: true, incomplete: false } | { ok: true, incomplete: { providerId, secretEnv } } | { ok: false, error }`. YAML first (atomic tmp+rename), then `.env`. On success raises pending holds: every harness whose current draft entries reference this provider gets `'credential'` if only the secret was added, `'model'` if the provider row itself changed model eligibility (compute from the validated draft).
  - `async writeProviderSecret(directory, secretEnv, value)` → `{ ok }` — reads latest `.env`, updates only that key, atomic replace (Q58), never returns the stored value; raises `'credential'` holds for referencing harnesses.
  - `async readDashboardState(directory)` → `{ valid, registry (secrets stripped), incomplete: [{ providerId, secretEnv }], pending }` (`pending` from `readPending`).
- All take the absolute config `directory` (the same one `index.js` resolves today).

- [ ] **Step 1: Write failing tests** — `addProvider` writes the row and reports `incomplete` when the secret is absent; a following `writeProviderSecret` empties `readDashboardState().incomplete`; duplicate id returns `{ ok: false, error }` with YAML unchanged; pending holds raised for referencing harnesses and not for others; no return value contains the secret (assert via `JSON.stringify`).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** — parse with `parseRegistryDocument`, append under `providers`, validate the whole draft, atomic-rename write; `.env` merge reuses the existing `environment()` parsing sibling in `model-configuration.js`. **Step 4: Run** — PASS; `node --test test/model-configuration.test.js` PASS. **Step 5: Commit** — `feat: dashboard provider add and secret write`

### Task 5: Model add/edit/remove and defaults (Q11/Q12/Q19/Q20/Q40, Q13/Q17)

**Files:**
- Modify: `src/dashboard-registry.js`
- Test: `test/dashboard-registry.test.js`

**Interfaces:**
- Produces:
  - `async addModel(directory, model)` → `{ ok } | { ok: false, error }`
  - `async updateModel(directory, id, model)` → `{ ok } | { ok: false, error }`
  - `async removeModel(directory, id)` → `{ ok } | { ok: false, error }` — YAML-only removal; native removal happens at the next apply (Q13); removing a model that is some runtime's current default is rejected until the default changes (Q20).
  - `async setRuntimeDefault(directory, harness, id)` → `{ ok } | { ok: false, error }` — Q20 ineligible default rejected.
  - All validate the full draft (Q11/Q12/Q19/Q40 live inside `validateRegistryDraft`) and raise `'model'` pending holds for affected harnesses on success.

- [ ] **Step 1: Write failing tests** — add a model with provider-scoped identity (Q11 shape from `docs/central-model-configuration.md`); ineligible default rejected (Q20); default-model removal rejected; an unrepresentable reasoning value is rejected with the defect error (Q19); successful edits raise `'model'` holds.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** — same edit-and-validate flow as Task 4. **Step 4: Run** — PASS. **Step 5: Commit** — `feat: dashboard model editing and defaults`

### Task 6: Registry repair save (Q49)

**Files:**
- Modify: `src/dashboard-registry.js`
- Test: `test/dashboard-registry.test.js`

**Interfaces:**
- Produces: `async saveRegistry(directory, source)` → `{ ok } | { ok: false, errors: [...] }` — parse and validate the full text; save only when the whole registry validates; never save invalid text; never substitute cached content. Does not change pending holds.

- [ ] **Step 1: Write failing test** — broken registry in a temp dir: `saveRegistry` with broken text returns `{ ok: false, errors }` and leaves the file unchanged; with repaired text saves and `readDashboardState().valid` is true.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS. **Step 5: Commit** — `feat: dashboard registry repair save`

### Task 7: Hold gates at admission points

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/conversations.js`, `src/dsh-auth.js`, `src/index.js`
- Test: `test/conversations.test.js`, `test/dsh-auth.test.js`

**Interfaces:**
- Produces: `installConversations` accepts optional dep `holdGate: async harness => undefined | { kind, message }`. When it returns a hold, the sessions POST route and the message dispatch route refuse with `Response.json({ error: message }, { status: 409 })`. Callers without `holdGate` unchanged.
- Produces: `installDshAuthentication`'s stream admission calls `holdGate('dsh')` before `authority.admit()` (option wired through its options object).
- Produces: in `index.js`, `holdGate = harness => readPending(config.modelRegistryDir ?? process.env.PSHERMES_MODEL_CONFIG_DIR).then(p => admissionHoldMessage(p.holds, harness))`, passed to both installers.
- In-flight rule: admission-only; no change to running paths (nothing is cancelled).

- [ ] **Step 1: Write failing tests** — create with a credential hold → 409 with the Japanese message; message dispatch likewise; unaffected harness passes; dsh stream admission with a dsh hold refuses without calling `authority.admit`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (small additions at each route start). **Step 4: Run** — new tests PASS; existing conversations/dsh-auth suites PASS. **Step 5: Commit** — `feat: pending hold admission gates`

### Task 8: Refreshable configuration snapshot (index.js refactor)

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/configuration-snapshot.js`
- Modify: `packages/pshermes-hermes-adapter/src/index.js`
- Test: `packages/pshermes-hermes-adapter/test/configuration-snapshot.test.js`

**Interfaces:**
- Consumes: the shape of `prepareModelConfiguration(directory)`'s result (`registry`, `entries.{hermes,pi,dsh}`, `environments.{pi,hermes}` — exact field names at `src/model-configuration.js:226-280`).
- Produces: `createConfigurationSnapshot(initial)` → `{ current, swap(fresh) }`; `current` exposes `entriesFor(harness)`, `catalogFor(harness)` (reuse `entryCatalog`), `defaultEntryFor(harness)`, `piEnvironment`, `unsetEnv`, `hermesEnvironment`, `chatgptModelsForDsh` (frozen at construction — dsh is Host-restart-bound by design), `needsAuthentication(provider, model, harness)`.
- Produces: `index.js` refactor — every `central`-closing site (`mount`'s entry lookup, `installConversations` catalogs/defaults, the Pi mount's spawn environment, the Hermes backend env factory) reads `snapshot.current.*` at call time. Behavior with a never-swapped snapshot is identical to today: the full existing suite must stay green unchanged. `swap` is synchronous single-assignment; concurrent callers see the old or the new whole snapshot, never a mix.

- [ ] **Step 1: Write failing tests** — two `prepareModelConfiguration`-shaped fakes; `current` reflects A; `swap(B)`; `catalogFor('hermes')` and `piEnvironment` now reflect B; `chatgptModelsForDsh` still reflects A.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement the module and refactor `index.js` mechanically** (`central.entries.hermes.find(...)` → `snapshot.current.entriesFor('hermes').find(...)` etc.). **Step 4: Run** — new test PASS + `node --test` full suite PASS. **Step 5: Commit** — `refactor: refreshable configuration snapshot`

### Task 9: Apply engine (publish, Hermes restart, Pi next-spawn, snapshot swap)

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/apply-engine.js`
- Modify: `packages/pshermes-hermes-adapter/src/index.js` (wire the engine; pass a Pi-spawn hook into the Pi mount)
- Test: `packages/pshermes-hermes-adapter/test/apply-engine.test.js`

**Interfaces:**
- Consumes: `prepareModelConfiguration`, `publishModelConfiguration`, `createConfigurationSnapshot` (Task 8), `readPending`/`clearPending` (Task 3). The plugin already holds the startup lock; the engine must NOT re-acquire it.
- Produces: `createApplyEngine({ directory, snapshot, deps })` with `deps = { isIdle: async () => boolean, restartHermesBackend: async hermesEnvironment => ({ ok, detail }) , piSpawnVerified: async () => void }`; `requestApply()` → `{ ok: true, perRuntime: { hermes: 'applied'|'failed', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' } } | { ok: false, error }`.
- Flow: `isIdle()` false → refuse (no queue) → `prepareModelConfiguration` → `publishModelConfiguration` (its mid-flight-change refusal propagates as `{ ok: false, error }`, pending intact, snapshot not swapped) → Hermes: `restartHermesBackend(fresh.environments.hermes)` (backend stop, start with the passed env, gateway-connect verification); on verified start `clearPending(directory, 'hermes')` → Pi: publish already wrote the targets; `piSpawnVerified` (wired from the Pi mount on each successful spawn verification) clears Pi pending → `snapshot.swap(fresh)` → dsh: pending left, UI states 「次回Host再起動時に適用」.
- `restartHermesBackend` lives in `index.js` (it reaches the shared backend handle) and rebuilds env from the fresh plan — the frozen apply-time env must not survive.

- [ ] **Step 1: Write failing tests** — (a) refuses while busy; (b) happy path with fake deps: publish called with the fresh plan, Hermes restarted with the fresh env (assert the env passed), hermes pending cleared, snapshot swapped, dsh left pending; (c) publish failure → `{ ok: false, error }`, pending untouched, snapshot not swapped; (d) `piSpawnVerified` clears pi pending only.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS + full suite PASS. **Step 5: Commit** — `feat: apply engine with verified per-runtime activation`

### Task 10: ADR-0144 and docs rewrite

**Files:**
- Create: `docs/adr/0144-online-account-operations-through-the-management-surface.md`
- Modify: `docs/central-authentication.md` (`:13-29` stopped-ownership clauses and drifted recovery narrative), `docs/install.md:78-79` (argument order)

**Interfaces:**
- Produces: ADR-0144 (`status: accepted`, repo ADR format) documenting: WebUI-initiated login/logout/status allowed while running when (i) owner-authenticated dashboard routes with explicit consent, (ii) store transaction serialization, (iii) affected sessions held at next admission until re-bound, (iv) uncertain outcomes stay fail-closed; CLI unchanged; `docs/central-authentication.md` rewritten to match, keeping every other constraint (no bearer export, no auth select, redaction, uncertain-refresh blocking) intact.

- [ ] **Step 1: Write ADR-0144** per spec §5, quoting the four conditions verbatim from the spec.
- [ ] **Step 2: Rewrite the docs sections** and fix `install.md` command examples (`auth login --config-dir <dir> --consent`).
- [ ] **Step 3: Verify** — `grep -n "exclusive stopped ownership" docs/central-authentication.md` returns no requirement contradicting ADR-0144 for WebUI operations; `grep -rn "0144" docs/` cross-references resolve.
- [ ] **Step 4: Commit** — `docs: ADR-0144 online account operations; fix auth docs`

### Task 11: Online SIWC login/logout with re-admission

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/dashboard-service.js` (auth half)
- Modify: `packages/pshermes-hermes-adapter/src/account-cli.js` (extract browser open), `src/native-auth.js` (re-open on `adoption-required`)
- Test: `packages/pshermes-hermes-adapter/test/dashboard-service.test.js` (new), extend `test/central-request.test.js`

**Interfaces:**
- Consumes: `createCentralAuth({ directory: join(directory, '.pshermes-auth') })` (existing); `openOsBrowser(url)` exported from `account-cli.js` (extract the existing OS-browser open; account-cli keeps working).
- Produces: `installDashboardService(ctx, { directory, snapshot, applyEngine })` registering (exact path, methods, `no-store`, redacted `{ error }`):
  - `POST /api/pshermes/dashboard/auth/login` — body `{ consent: true }` required else 400; calls `auth.login({ onAuthorization: url => openOsBrowser(url) })`; response is the redacted status shape only (generation, active registration id/label, state); no URL or token anywhere in the body.
  - `POST /api/pshermes/dashboard/auth/logout` — same boundary; no `expectedGeneration` required from the UI (the store transaction serializes races).
- Produces: `native-auth.js` authority wraps `resolveCredential` so an `adoption-required` error triggers exactly one re-open (fresh binding from current store status) before failing admission. Pi already re-opens per admission.
- Hold semantics: no in-flight cancellation; the next admission of a ChatGPT-route session re-binds. No Host restart.

- [ ] **Step 1: Write failing tests** — login without consent → 400; happy path with the fake SIWC provider (reuse `test/central-auth.test.js` fixture patterns) returns redacted status with changed generation and no issuer URL/token in `JSON.stringify(body)`; `openOsBrowser` receives the authorization URL; authority re-bind: bind an authority to generation A, bump the store generation via fake login, `admit()` re-opens and succeeds instead of throwing `adoption-required`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (route + re-open wrapper + `openOsBrowser` extraction). **Step 4: Run** — new tests PASS; full suite PASS (account-cli still works: covered by suite-level smoke of `startup.js auth` argument parsing in existing tests). **Step 5: Commit** — `feat: online SIWC login with next-admission re-binding`

### Task 12: Dashboard data routes

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/dashboard-service.js` (data half), `src/index.js` (call `installDashboardService` in `apply` when the registry directory is set)
- Test: `packages/pshermes-hermes-adapter/test/dashboard-service.test.js`

**Interfaces:**
- Consumes: `readDashboardState`, `addProvider`, `writeProviderSecret`, `addModel`, `updateModel`, `removeModel`, `setRuntimeDefault`, `saveRegistry` (Tasks 4-6), `applyEngine.requestApply()` (Task 9), auth routes (Task 11).
- Produces (all: exact path, method list, `no-store`, JSON `{ error }`, 404 unknown, request-body validation in the style of `conversations.js:59-99`):
  - `GET /api/pshermes/dashboard/overview` → `{ registryValid, incomplete, auth (redacted), pending: { hermes, pi, dsh } }`
  - `POST /api/pshermes/dashboard/providers` → `addProvider` result
  - `POST /api/pshermes/dashboard/providers/:id/secret` → `writeProviderSecret` result (id → secretEnv resolved from the registry)
  - `POST /api/pshermes/dashboard/models`, `PATCH /api/pshermes/dashboard/models/:id`, `DELETE /api/pshermes/dashboard/models/:id` → model edit results
  - `POST /api/pshermes/dashboard/defaults` → `setRuntimeDefault` result
  - `PUT /api/pshermes/dashboard/registry` → `saveRegistry` result
  - `POST /api/pshermes/dashboard/apply` → `requestApply` result
- Review-Focus redaction test lives here: plant a real-looking secret and token in the config dir; assert every route's stringified response contains neither.

- [ ] **Step 1: Write failing tests** — one happy-path test per route against a temp config dir using the existing `ctx.connection.fetch.register` fake-harness pattern from `test/conversations.test.js`; apply route returns the per-runtime result; the redaction test.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS + full suite PASS. **Step 5: Commit** — `feat: dashboard service routes`

### Task 13: Client panel, sidebar entry, browser acceptance

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/client.js` (DashboardPanel + slot registrations)
- Test: `packages/pshermes-hermes-adapter/test/client.test.js`, `packages/pshermes-hermes-adapter/test/client-browser.test.js`

**Interfaces:**
- Consumes: composite-key harness (Task 1); routes (Tasks 11-12); installed dsh rc.3 `sidebar.panellist`/`main` contracts — re-verify in `@deepseek-ai/dsh-client-ui-plugin-manager/src/client/index.ts` before writing.
- Produces in `client.js`:
  - `ctx.slots.inject('sidebar.panellist', ...)` → `register({ name: 'sidebar.panellist', id: 'pshermes-dashboard', label: () => 'pshermes' }, DashboardIcon)` (icon reuses the existing `HermesMark` brand image).
  - `ctx.slots.inject('main', ...)` → `register({ name: 'main', key: 'pshermes-dashboard' }, DashboardPanel)`.
  - `DashboardPanel`: tabs Overview / Providers / Models / Runtimes; Overview polls `GET .../overview` (5 s interval, existing HermesSettings pattern); Providers form → POST providers then secret; SIWC button → POST auth/login with a 「ブラウザで認証を完了してください」 progress state then polls status; Models tab lists entries with add/edit forms; Runtimes tab shows per-runtime Active/Pending/Failed, the apply button, and the dsh 「次回Host再起動時に適用」 line. Every fetch: `cache: 'no-store'`, `AbortSignal.timeout`, `role="alert"` errors — existing component style.

- [ ] **Step 1: Write failing client tests** (unit harness) — both registrations present under composite keys; DashboardPanel renders overview data from a fake fetch; login button posts to the auth route; apply button posts and renders per-runtime results; the dsh line states Host restart.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement the component and registrations** (after re-verifying installed rc.3 panellist icon props and keyed-main registration).
- [ ] **Step 4: Run unit tests** — PASS.
- [ ] **Step 5: Extend `test/client-browser.test.js`** — sidebar shows the pshermes entry; clicking selects the panel; panel shows overview from a fake route; run the browser suite with its existing runner.
- [ ] **Step 6: Commit** — `feat: pshermes dashboard panel in the dsh WebUI`

### Task 14: Full verification and handoff notes

**Files:**
- Modify: `docs/STATUS.md` (new slice section, established format)

**Interfaces:** none.

- [ ] **Step 1: Full suite** — `node --test` in `packages/pshermes-hermes-adapter` and `packages/pshermes-session`: all PASS.
- [ ] **Step 2: Browser acceptance in a disposable profile** with a fake auth store (fake-provider login, provider add → Pending visible, apply → hold clears, panel navigation), following the repo's browser verification pattern in `docs/verification/`; write the dated verification record.
- [ ] **Step 3: STATUS.md slice section** — what shipped; explicitly out of scope (drift detection, remote-WebUI SIWC, dsh-native live apply); the live login round trip and real provider add left to the owner on the live installation; the dsh 0.2.2-rc.3 pin.
- [ ] **Step 4: Commit** — `docs: dashboard slice status and verification`
