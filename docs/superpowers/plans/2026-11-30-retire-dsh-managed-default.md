# Retire the dsh managed-default override and the dsh configuration projection — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** dsh owns its default model and pshermes stops writing the dsh profile patch, with a one-time repair of the artefacts older versions left behind.

**Architecture:** The seed and the entitlement decision become one small runtime module that reads the Canonical Model Registry, asks dsh's own `configEditor` for the `agent-default-model` row, and writes only when the owner has never overridden it. A separate pure repair function removes the two bridge rows and the isolate key from an existing patch once. Only then is the dsh branch of Model Configuration Projection deleted, so no release ever leaves a profile without a default and without its service.

**Tech Stack:** Node 22/24 ESM, `node:test`, YAML documents via `yaml`, dsh 0.2.3 services (`configEditor`, `agentDefaultModel`, `profileContext`).

**Spec:** GitHub issue #105, "Retire the dsh managed-default override and the dsh configuration projection" (`docs/superpowers/specs/` holds no copy; read the issue).

## Global Constraints

- Pi and Hermes projection output stays byte-identical: no task may change their emitted files.
- pshermes never overwrites an existing dsh default selection; the seed runs only when the `agent-default-model` row has no owner override.
- The repair is idempotent and touches exactly two rows (`pshermes-managed-default`, `pshermes-managed-default-bridge`) and one key (`isolate.agentDefaultModel`); anything else in the patch is left as authored.
- No fallback that writes the profile patch on failure: a failed seed or repair reports a notice.
- Every new behaviour gets a test that fails before the change (red), then passes (green).
- The suite command is `npm test` inside `packages/pshermes-hermes-adapter`; storage-backed and composition cases run with `PSHERMES_DSH_ENTRY` set to the installed dsh entry.

## Review Focus

1. An owner who already chose a model before upgrading: the seed must not move their default, and the repair must not disturb their row.
2. A profile whose patch lists `pshermes-managed-default` twice or inside a `.dsh`-shaped nested insert: repair must remove every occurrence or refuse, never remove one and leave the other.
3. A Host started with `PSHERMES_MODEL_CONFIG_DIR` unset or relative: seeding must report a notice, not throw, and must not create files.
4. A `models.yml` default that names an API-key connection while the dsh patch still has the old isolate: the repaired row must read the same provider the picker group reports.
5. A second Host start after a successful seed: no second write, no reload churn, and readiness still `active`.

---

### Task 1: Decide the dsh default route from the registry

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/dsh-default.js`
- Create: `packages/pshermes-hermes-adapter/test/dsh-default.test.js`
- Modify: `packages/pshermes-hermes-adapter/src/model-configuration.js` (export the predicate it already computes; do not change its behaviour)

**Interfaces:**
- Consumes: `modelIdParts` from `@pshermes/provider/model-id`, `localProvider as catalogProvider` and `localNativeProvider` as used today.
- Produces:
  - `dshDefaultRoute({ registry, entries }) -> { provider: string, model: string } | undefined`
  - `shouldSeed({ inherited, override }) -> boolean`

- [ ] **Step 1: Write the failing test**

```js
// test/dsh-default.test.js
test('a declared ChatGPT default keeps the plan group, an API-key default its own group', () => {
  const registry = { providers: { pshermes: {}, openai: { auth: 'chatgpt' }, work: {} },
    defaults: { dsh: 'openai/gpt-6.2-sol' } }
  assert.deepEqual(dshDefaultRoute({ registry, entries: [] }), { provider: 'pshermes', model: 'openai/gpt-6.2-sol' })
  assert.deepEqual(dshDefaultRoute({ registry: { ...registry, defaults: { dsh: 'work/alpha' } }, entries: [] }),
    { provider: 'pshermes-work', model: 'work/alpha' })
  // A legacy default whose connection is configured elsewhere is still a plan offer.
  assert.deepEqual(dshDefaultRoute({ registry: { providers: { pshermes: {} }, defaults: { dsh: 'plan@reg-1/org/m' } }, entries: [] }),
    { provider: 'pshermes', model: 'plan/org/m' })
})

test('the seed runs only while the owner has never overridden the row', () => {
  assert.equal(shouldSeed({ inherited: { provider: 'deepseek-official', model: 'deepseek-flash' }, override: {} }), true)
  assert.equal(shouldSeed({ inherited: { provider: 'pshermes', model: 'plan/org/m' }, override: { model: 'plan/org/m' } }), false)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/dsh-default.test.js`
Expected: FAIL — `dshDefaultRoute is not a function` (module missing).

- [ ] **Step 3: Implement `dsh-default.js`**

Move the plan predicate out of `model-configuration.js` verbatim (declared ChatGPT definition, declared provider `auth === 'chatgpt'`, saved legacy default with an undeclared connection) and return `{ provider: plan ? 'pshermes' : catalogProvider(model), model: canonicalModelId(defaults.dsh) }`. `shouldSeed` returns `Object.keys(override).length === 0`. Export both; have `model-configuration.js` import the predicate so its existing projection behaviour is unchanged.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/dsh-default.test.js && node --test test/model-configuration.test.js`
Expected: both PASS, and the projection suite reports no change in emitted bytes.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/dsh-default.js packages/pshermes-hermes-adapter/src/model-configuration.js packages/pshermes-hermes-adapter/test/dsh-default.test.js
git commit -m "feat(adapter): own the dsh default route decision in one place"
```

### Task 2: Seed dsh's default through its own configuration editor

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/dsh-default.js` (add `seedDshDefault`)
- Modify: `packages/pshermes-hermes-adapter/src/index.js` (call it after readiness, before services mount)
- Test: `packages/pshermes-hermes-adapter/test/dsh-default.test.js`

**Interfaces:**
- Consumes: Task 1's `dshDefaultRoute` and `shouldSeed`; a `configEditor` service exposing `configuration(): Array<{ entry, inherited, override }>` and `edit(entry, change)`.
- Produces: `seedDshDefault({ editor, route, log }) -> Promise<'seeded' | 'kept' | 'unavailable'>`

- [ ] **Step 1: Write the failing test**

```js
test('the seed writes once, keeps an owner override, and reports an absent editor', async () => {
  const edits = []
  const editor = { configuration: () => [{ entry: { options: { id: 'agent-default-model' } },
      inherited: { provider: 'deepseek-official', model: 'deepseek-flash' }, override: {} }],
    edit: async (entry, change) => { edits.push(change({}, {})) } }
  const route = { provider: 'pshermes', model: 'plan/org/m' }
  assert.equal(await seedDshDefault({ editor, route }), 'seeded')
  assert.deepEqual(edits, [{ provider: 'pshermes', model: 'plan/org/m' }])
  assert.equal(await seedDshDefault({ editor: { configuration: () => [{ entry: {},
    inherited: { provider: 'pshermes', model: 'plan/org/m' }, override: { model: 'plan/org/m' } }] }, route }), 'kept')
  assert.equal(await seedDshDefault({ editor: undefined, route }), 'unavailable')
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/dsh-default.test.js`
Expected: FAIL — `seedDshDefault is not a function`.

- [ ] **Step 3: Implement `seedDshDefault`**

Find the single `configuration()` row whose `entry.options.id === 'agent-default-model'`; `kept` when it is absent, `unavailable` when there is no editor or no route, otherwise `shouldSeed` decides between `edit(entry, current => ({ ...current, ...route }))` (`seeded`) and `kept`. Never throw for these three cases. Call it from `apply()` once readiness is `active` or `stale`, before the model routes mount, and log `seeded` at info level so the dashboard copy can refer to it.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/dsh-default.test.js && node --test test/index.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(adapter): seed the dsh default once through dsh's configuration editor"
```

### Task 3: Repair a patch that still carries the old override

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/dsh-default.js` (add `repairManagedDefault`)
- Test: `packages/pshermes-hermes-adapter/test/dsh-default.test.js`

**Interfaces:**
- Produces: `repairManagedDefault(document) -> { document, changed: string[] }`, a pure YAML-document edit using the same `yaml` helpers `model-configuration.js` already imports.

- [ ] **Step 1: Write the failing test**

```js
test('repair removes the two rows and the isolate key, once', () => {
  const input = parse(['- id: agent-default-model', '  isolate:', '    agentDefaultModel: pshermesManagedDefault',
    '- id: pshermes-managed-default-bridge', '  name: "@pshermes/hermes-adapter/managed-default-bridge"',
    '- id: pshermes-managed-default', '  name: "@pshermes/hermes-adapter/managed-default"',
    '- id: pshermes-hermes-adapter', '  config: {}'].join('\n'))
  const { document, changed } = repairManagedDefault(input)
  assert.deepEqual(changed.sort(), ['isolate', 'pshermes-managed-default', 'pshermes-managed-default-bridge'].sort())
  const rows = document.toJSON()
  assert.equal(rows.some(row => row.id.startsWith('pshermes-managed-default')), false)
  assert.equal(rows.find(row => row.id === 'agent-default-model').isolate, undefined)
  // Idempotent: a clean document is returned unchanged and reports nothing.
  assert.deepEqual(repairManagedDefault(document).changed, [])
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/dsh-default.test.js`
Expected: FAIL — `repairManagedDefault is not a function`.

- [ ] **Step 3: Implement the repair and wire it once**

Remove every row whose `id` is one of the two names (including inside `insert` sequences, since older releases appended them there) and delete `isolate.agentDefaultModel` when it equals `pshermesManagedDefault`. In `index.js`, run it only when `ctx.get('profileContext')?.patchPath` exists: read the file, repair, and write it back only when `changed` is non-empty; a read or write failure logs a notice and leaves the file alone.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/dsh-default.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "fix(adapter): remove the retired dsh default override from an existing profile"
```

### Task 4: Delete the override modules and the dsh projection branch

**Files:**
- Delete: `packages/pshermes-hermes-adapter/src/managed-default.js`, `packages/pshermes-hermes-adapter/src/managed-default-bridge.js`, `packages/pshermes-hermes-adapter/src/native-model-validation.js`
- Modify: `packages/pshermes-hermes-adapter/package.json` (drop the two subpath exports), `src/model-configuration.js` (dsh branch), `src/index.js` (cutover check, `dshKeysProjected` source), `src/dashboard-service.js` (native preflight, foreign-profile refusal), `src/readiness.js`
- Test: `packages/pshermes-hermes-adapter/test/model-configuration.test.js`, `test/readiness.test.js`

**Interfaces:**
- Produces: `prepareModelConfiguration` no longer returns a dsh target or ownership entry, and `readinessOf` no longer compares the dsh patch; `plan.localDsh` keeps `{ directory, entries, inferenceKey }`.

- [ ] **Step 1: Write the failing tests**

```js
test('a loopback install no longer projects or owns the dsh profile patch', async t => {
  const f = await fixture(t)
  const plan = await prepareModelConfiguration(f.directory)
  assert.equal(plan.targets.dsh, undefined)
  assert.equal(plan.writes.some(write => write.file === f.dsh), false)
  assert.equal(JSON.parse(plan.writes.find(write => write.file.endsWith('ownership.json')).content).targets.dsh, undefined)
  // A registry that still lists the retired location prepares without a defect.
  const plan2 = await prepareModelConfiguration(await fixtureWithRuntimesDsh(t))
  assert.ok(plan2)
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/model-configuration.test.js`
Expected: FAIL on `plan.targets.dsh` being defined.

- [ ] **Step 3: Delete the branch**

Remove the patch load/validate/write block, the two inserted rows, the isolate write, `generated/dsh.env`, `targets.dsh`/`targets.dshEnv`, the dsh ownership entry, the `runtimes.dsh` schema requirement (accept and ignore it), the native validation import and its dashboard preflight, the foreign-profile comparison, and the two modules with their exports. Keep `localDsh`'s `{ directory, entries, inferenceKey }` and Pi/Hermes output unchanged.

- [ ] **Step 4: Run the full suite**

Run: `cd packages/pshermes-hermes-adapter && npm test`
Expected: PASS, with the byte-identical Pi/Hermes assertions unchanged and the deleted-case tests rewritten to assert absence.

- [ ] **Step 5: Commit**

```bash
git commit -am "refactor(adapter): delete the dsh configuration projection and the managed-default override"
```

### Task 5: State the new ownership rule in readiness, docs and the domain model

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/readiness.js`, `src/dashboard-service.js` (copy), `docs/install.md`, `docs/STATUS.md`, `CONTEXT.md`, `docs/adr/` (new ADR)
- Test: `packages/pshermes-hermes-adapter/test/readiness.test.js`

**Interfaces:** none new; readiness keeps its four states.

- [ ] **Step 1: Write the failing test**

```js
test('readiness no longer turns on the dsh patch bytes', async () => {
  const directory = await loopbackFixture(t) // dsh patch deliberately different
  assert.deepEqual(await readinessOf({ modelRegistryDir: directory }, { prepare }), { state: 'active' })
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/readiness.test.js`
Expected: FAIL with `stale`.

- [ ] **Step 3: Implement**

Readiness reports `active` from the managed files it still writes. The dashboard's Setup/Apply copy says pshermes no longer writes the dsh profile and that dsh keeps its own default. Add an ADR recording the ownership change and superseding ADR-0145's bridge-row clauses; amend the glossary's Per-Runtime Default Model entry with the dsh exception.

- [ ] **Step 4: Verify and commit**

Run: `npm test` (adapter) and `cd packages/pshermes && npm test`
Expected: both PASS.

```bash
git commit -am "docs: record that dsh owns its default after pshermes seeds it"
```
