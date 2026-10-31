# Manual Hermes Model Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make fresh explicit Hermes conversations use the stock model/reasoning picker without following another Harness's model-first route.

**Architecture:** Generalize the shipped manual-Pi catalog/creation path to Hermes. Server-side native routing stays separate from the canonical provider shown in the stock picker; established native conversations and histories are never rebound.

**Tech Stack:** Existing Node ESM adapter, React stock dsh ModelDirectory/ModelSelect, `node:test`, existing Cordis/dsh and native Hermes Gateway.

**Spec:** [Approved-for-planning design §8](../specs/2026-10-31-central-codex-auth-design.md); [tracker #20](https://github.com/eitaar/pshermes/issues/20). Design is approved; execution is not yet authorized. This plan works with River/API-key models and does not require OAuth completion.

## Global Constraints

- “Native inference, tools, session ownership and canonical histories stay with each Harness.”
- “A model change starts a fresh conversation in the explicitly selected Harness; an effort-only change remains in the same conversation.”
- “Show one public canonical provider; keep native `custom:` syntax in native mappings only.”
- “Existing legacy Hermes views without a pin are not silently rebound.”
- Keep the stock picker, exact configured reasoning values and centrally configured per-Harness defaults.
- Start product work from current main, at least `a4e4823461edb081ad8a09e9239845645a74cb57`, in an approved isolated worktree. Do not use the older dirty original checkout or the unconfirmed researcher's worktree.
- No owner-profile edits, real inference, automatic restart, deployment, merge or native history rewriting in these tasks.

## Review Focus

1. A native model provider `custom:river` must remain correct internally while the browser shows one `river` group (Tasks 1–2).
2. Registry order must not redefine `defaults.hermes`, including when its model-first route prefers dsh (Task 1).
3. An old Hermes view missing `modelRoute` must not acquire a guessed route while being opened/restored (Tasks 1–2).
4. Slow/failed model creation or effort readback must preserve the current conversation/selection and report failure, not fallback (Task 2).
5. Reload, effort changes and model changes must retain correct manual/model-driven identity without mutating persistent defaults (Task 3).

---

## File structure and dependency order

All source/test paths below are relative to `packages/pshermes-hermes-adapter/` unless prefixed `docs/`.

- New private `src/harness-models.js`: derive a native per-Harness configuration plus safe public catalog from prepared central entries. No new registry or config authority.
- Modify `src/index.js`: use that derivation for Pi and Hermes while retaining global `config` for model-first routing.
- Modify `src/conversations.js`: publish per-Harness catalogs, validate selected model/effort, pin fresh manual routes, report legacy/pinned selection metadata.
- Modify `src/client.js`: manual Harness endpoint selection, canonical provider projection and explicit legacy new-conversation UX.
- Extend `test/conversations.test.js`, `test/client.test.js`, `test/model-routing.test.js`, `test/settings.test.js`, `test/adapter.test.js`; add `test/harness-models.test.js`.
- Create `fixtures/manual-hermes-web.mjs` and `test/manual-hermes-browser.test.js` using the same agent-browser CLI as `test/client-browser.test.js`. The existing browser suite consumes an already-authenticated tab; it is not a disposable Host launcher and must not be pointed at the owner's WebUI for this change.

Task 1 produces the server Interface; Task 2 consumes it; Task 3 exercises both in the existing fixture.

### Task 1: Native manual-Hermes catalog and route pinning

**Files:** Create `src/harness-models.js`, `test/harness-models.test.js`; modify `src/index.js`, `src/conversations.js`, `test/conversations.test.js`, `test/adapter.test.js`.

**Interfaces:**

- `prepareHarnessModels(config, central, harness: 'pi'|'hermes') -> { config, defaultModel, modelCatalog }`. With central entries, `config.modelRoutes` uses native provider/effort spellings for that Harness. `modelCatalog` is `[{ model, harness, provider, reasoning:{efforts:[{id,name}]} }]` with `provider = entry.providerId` (canonical). `defaultModel` resolves the exact central per-Harness default.
- In legacy mode return the existing config, undefined default and an equivalent catalog limited to that Harness's explicitly configured routes; do not strip guessed `custom:` prefixes from arbitrary unmanaged providers.
- Add optional `modelCatalog` to existing `installConversations` dependencies; omitted preserves existing legacy tests/behavior. Validate an injected catalog against its exact native route before publication.
- `GET /api/pshermes/{pi|hermes}/models` returns `{models}` with `no-store`. `POST .../sessions` accepts only optional `workspaceId`, `model`, `reasoningEffort`; client cannot supply provider/Harness.
- Selected model chooses the native provider from `config.modelRoutes[model]`, never the public catalog provider. `defaultModel` selects the central native default and its first explicitly allowed effort.
- Add `selectionMode:'pinned'|'legacy'` to owned settings responses based on the saved view's route pin, not on a guessed current native model.

- [ ] **Step 1: Add failing server/derivation regressions.**

Use the current conversation test's `host()` helper; extend it to pass `modelCatalog` and access the correct per-Harness create path. Assert the core separation:

```js
assert.equal(prepared.config.modelRoutes.deepseek.provider, 'custom:river')
assert.equal(prepared.modelCatalog.find(entry => entry.model === 'deepseek').provider, 'river')
assert.equal(prepared.defaultModel, 'deepseek')
assert.equal(globalConfig.modelRoutes.deepseek.harness, 'dsh')
assert.match(created.sessionId, /^session-pshermes-hermes-/)
assert.equal(h.views.get(created.sessionId).modelRoute.provider, 'custom:river')
```

Name tests `manual Hermes uses distribution eligibility and its configured default`, `manual catalogs separate canonical and native providers`, `manual selection refuses unknown fields and efforts before publication`, and `legacy Hermes restore never invents a route pin`. Assert all malformed/foreign provider/Harness/model/effort/workspace inputs return 400, mounts/publications stay zero; the same view restores the exact native route; legacy saved mappings are byte-equivalent after read-only restore. Cover explicit Pi parity and central entries excluded from Hermes.

- [ ] **Step 2: Run RED.**

Run: `node --test packages/pshermes-hermes-adapter/test/harness-models.test.js packages/pshermes-hermes-adapter/test/conversations.test.js`.
Expected: the new derivation import/explicit Hermes catalog assertions fail; existing native ownership tests must not fail for an unrelated reason.

- [ ] **Step 3: Implement the stated Interfaces.**

Keep `installModelRouting(ctx, config, ...)` on global config. Supply separate prepared configs to `installConversations` and the corresponding mount options. Pin a fresh manual Hermes route only when an eligible default/catalog exists; legacy installations without configured Hermes routes keep their old unpinned creation behavior. Never add a pin during attach/restore. Keep global model-driven `create(workspaceId, nativeRoute)` calls valid. Settings metadata must wrap, not replace, existing recovery/unavailable/native readback.

- [ ] **Step 4: Run GREEN and adjacent tests.**

Run: `node --test packages/pshermes-hermes-adapter/test/harness-models.test.js packages/pshermes-hermes-adapter/test/conversations.test.js packages/pshermes-hermes-adapter/test/adapter.test.js packages/pshermes-hermes-adapter/test/model-routing.test.js`.
Expected: zero failures; exact defaults/native providers/global routes unchanged outside manual catalog plumbing.

- [ ] **Step 5: Commit only these source/tests.** Suggested message: `fix: expose eligible models for explicit Hermes conversations`.

### Task 2: Stock picker integration and safe legacy presentation

**Files:** Modify `src/client.js`, `test/client.test.js`.

**Interfaces:**

- Change the private client helper to `createModelSession(selection, workspaceId, manualHarness?: 'pi'|'hermes')`; absent uses `/api/pshermes/sessions`, present uses `/api/pshermes/${manualHarness}/sessions`.
- A pinned fresh manual Hermes view adapts ModelDirectory like manual Pi. Both manual catalogs exclude unrelated native groups; model-first catalogs retain native dsh groups.
- The projected selection's provider is canonical; native provider equality remains server-owned. An effort-only change posts `{sessionId, reasoningEffort}` to the owning Harness and confirms readback before updating the selection.
- `selectionMode:'legacy'` leaves existing native settings read-only and offers an explicit `新しいHermes会話でモデルを選ぶ` button. It calls the existing fresh-Hermes creation path and never mutates the old mapping. Pending mode metadata must not briefly expose the wrong native model control.

- [ ] **Step 1: Write failing tests using existing `load()`/directory fixtures.**

Name tests `manual Hermes model change keeps Hermes ownership`, `canonical River is the only manual provider group`, `legacy Hermes offers a fresh conversation without rebind`, and `failed Hermes selection leaves the old selection visible`.

```js
assert.equal(selectionRequest.url, '/api/pshermes/hermes/sessions')
assert.deepEqual(selectionRequest.body, {model:'deepseek', reasoningEffort:'high'})
assert.equal(reasoningRequest.url, '/api/pshermes/hermes/reasoning')
assert.equal(reasoningRequest.body.sessionId, originalSessionId)
assert.equal(opened.length, 0) // effort-only change
assert.deepEqual(groups.map(group => group.id), ['river'])
```

Cover fetch timeout, 400/503, malformed readback, unsupported effort, missing/deleted view, delayed load disposed before completion, manual Pi behavior and untouched native dsh directories. For failed model creation/effort readback assert no successful selection response or unexpected session navigation.

- [ ] **Step 2: Run RED.** Run `node --test packages/pshermes-hermes-adapter/test/client.test.js`; expect the new manual-Hermes assertions to fail.

- [ ] **Step 3: Generalize only the existing manual-Pi path.** Do not duplicate ModelSelect, introduce a second picker, route by canonical provider in the client, or trust a legacy prefix as a native pin. Clarify the Hermes status copy so read-only approval does not misleadingly label working model/effort controls read-only.

- [ ] **Step 4: Run GREEN.** Run `node --test packages/pshermes-hermes-adapter/test/client.test.js packages/pshermes-hermes-adapter/test/conversations.test.js`; expect zero failures.

- [ ] **Step 5: Commit.** Suggested message: `fix: retain manual Hermes ownership in the stock model picker`.

### Task 3: Persistence, native scoped reasoning and real browser verification

**Files:** Modify `test/settings.test.js`; create `fixtures/manual-hermes-web.mjs`, `test/manual-hermes-browser.test.js`; update `docs/central-model-configuration.md`, `docs/verification/central-model-phase1.md`, `docs/STATUS.md`.

**Interfaces:** Consume Tasks 1–2 unchanged. Reuse Hermes `runtime.setReasoning` and its session-scoped `config.set/get`; do not introduce another setting setter. The new fixture exports `withManualHermesWeb({dshEntry,browserEntry}, check)`; it creates temporary DSH/Hermes/Pi/config roots, starts a real dsh WebUI with the production client/adapter and a fake Hermes Gateway implementing session/settings/history methods, opens a named authenticated browser and disposes only those owned children in `finally`. Callback gets `{sessionName, stats(), restart()}`; `stats()` exposes observed session-scoped config calls, model identities, prompt count and default hashes, never auth. The fake gateway refuses all prompts and has no provider network access. Use `test/settings.test.js` for native-protocol setter semantics; clearly distinguish browser-fixture evidence from an actual installed Hermes backend.

- [ ] **Step 1: Add failing exact-path browser/persistence cases.** Browser test name: `manual Hermes selects a globally dsh-routed model and retains scoped effort`.

Assert fresh manual Hermes → stock picker → River model globally routed to dsh → new `session-pshermes-hermes-*` → mode remains Hermes. Change effort only, assert same view ID and scoped native `config.get`; reload restores the pin. Hash defaults/config before/after. Inject an identity mismatch and assert no native prompt dispatch. Open a legacy mapping and assert only explicit new-conversation migration is offered. Test busy effort refusal without state mutation. No paid inference.

- [ ] **Step 2: Run RED in the new disposable fixture.** Run `PSHERMES_MANUAL_HERMES_BROWSER=1 node --test --test-name-pattern='manual Hermes selects a globally dsh-routed model and retains scoped effort' packages/pshermes-hermes-adapter/test/manual-hermes-browser.test.js` with explicit `PSHERMES_DSH_ENTRY` and `PSHERMES_AGENT_BROWSER_ENTRY`. The test's browser session must come from `withManualHermesWeb`, never an inherited owner session. A skip is not RED or success. Record fixture initialization/transport failures separately from the expected regression. In Step 3 implement the fixture as well as any uncovered product correction.

- [ ] **Step 3: Fix only an uncovered violation in Tasks 1–2 and use the existing scoped setter.** If the browser proves the existing runtime contract already correct, no runtime production edit is needed. Record any actual native-session startup limitation rather than fabricate a ready status.

- [ ] **Step 4: Run all verification.**

Run `node --test packages/pshermes-hermes-adapter/test/settings.test.js` and the exact browser regression again; expected zero failures and zero skips for the requested opt-in case. Then run `node --test packages/*/test/*.test.js` with installed-native checks enabled; report exact passes/skips, changed-path LSP coverage, `git diff --check` and package dry-run. Reconcile old preview STATUS statements with published PR #19 review/deployment evidence without rewriting historical test counts or unrelated owner changes. Do not mark OAuth delivered.

- [ ] **Step 5: Commit and review.** Suggested message: `test: verify manual Hermes model and effort persistence`. Obtain a whole-branch Standards/Spec review before offering a PR. No merge/deployment is implied.

## Handoff

Self-review: the server/public-native identity split, central defaults, legacy no-rebind, async failures and persistence are each assigned above. This plan can ship separately while central OAuth's feasibility gate is unresolved. Execute only after owner chooses an execution method and confirms plan scope. Preserve the uncertain researcher worktree; use a new isolated implementation branch.
