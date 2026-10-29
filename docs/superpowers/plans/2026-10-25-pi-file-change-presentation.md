# Pi File-Change Presentation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Pi-owned dsh conversations the same changed-file evidence native dsh shows: accurate per-tool diff cards, `+N -M` turn summaries and stock file/diff links backed by retained evidence.

**Architecture:** A pshermes-managed Pi extension records bounded before/after content inside each standard `write`/`edit` operation and returns it in the tool result. The adapter turns each record into native `tool/result.meta` diff hunks plus native-named tool arguments, keeps the whole before/after in a bounded domain store keyed by session and turn, and serves turn summaries through a delegating `workspaceChanges` provider that reuses unchanged stock routes. The official Git observer stays mounted but isolated, so native chat keeps its own summaries.

**Tech Stack:** Node 22+/24 ESM, Pi 1.4.0 RPC (`--extension`), Cordis services/Loader `isolate`, dsh 0.2.1-rc.3 storage-domain, `node --test`.

**Spec:** `docs/superpowers/specs/2026-10-25-pi-file-change-presentation-design.md`

## Global Constraints

- Pi stays the executor: the observer never runs a tool, and native permission/policy extensions keep deciding. A shadowed or unrecognized `edit`/`write` implementation yields no evidence, not guessed evidence.
- Capture only regular text files inside the verified workspace: at most 1 MiB UTF-8 per before/after side, 8 MiB retained per turn, bounded comparison time, and every encoded record must still fit the existing 16 MB RPC limit and dsh session validation.
- No historical backfill, no retry, no reconstruction from current file contents, no weakened discard/pending gates, no dsh source or installed-package change, no new dependency, no global Pi config edit.
- Pinned versions: Pi `1.4.0`, dsh `0.2.1-rc.3`. Existing Hermes and native dsh behavior must not change.
- Stock client rule that drives card parity (`dsh-client-ui-tool/lib/client.js` `intendedDiff`/`diffCardModel`): a settled non-error root `write`/`edit` block needs native argument keys (`file_path`, `content`, `old_string`, `new_string`, `replace_all`) **and** `meta.diffs` of `{path, oldText, newText}`; `write` alone may fall back to the argument diff.

## Review Focus

- A `write` that creates a file must show a create card, while an identical-content overwrite must show no change — both are `write` with no argument-visible distinction; the card must come from evidence, not from the argument diff. Task 1 and Task 4 own the tests.
- Multi-edit `edit` calls have no native `old_string`; a naive translation would show one hunk while three changed. Task 1 pins the hunk count.
- An aborted call can still have written the file. Task 2 and Task 6 pin `partial` evidence without a success badge.
- Two extensions replacing `edit` in the same child, or a user's custom tool named `write`, must degrade to generic presentation instead of capturing someone else's semantics. Task 2 pins the identity check.
- A turn whose edits cancel out must report zero files and never publish an empty changed-file card. Task 2 and Task 4 pin the suppression.

---

### Task 1: Evidence-to-native mapping module

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/pi-change-evidence.js`
- Test: `packages/pshermes-hermes-adapter/test/pi-change-evidence.test.js`

**Interfaces:**
- Consumes: observer records `{nativeSessionId, toolCallId, path, before, after, reason?}` where `before` is `string | null`.
- Produces:
  - `nativeToolArgs(name: string, args: object) -> object | undefined` — native argument key shape for `write`/`edit`, else `undefined`.
  - `changeMeta(record) -> {diffs: {path, oldText, newText}[], operation: 'create'|'update', path: string} | undefined`
  - `turnChanges(records, {turn, cwd, timeoutMs}) -> {summary: {turn, cwd, files, total, added, deleted}, diffs: object[]}`
  - `failures(records) -> {path: string, reason: string}[]`

- [ ] **Step 1: Write the failing test**

```js
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {nativeToolArgs, changeMeta, turnChanges, failures} from '../src/pi-change-evidence.js'

test('nativeToolArgs keeps Pi write and edit usable by the stock diff card', () => {
  assert.deepEqual(nativeToolArgs('write', {path: 'a.txt', content: 'x\n'}), {file_path: 'a.txt', content: 'x\n'})
  assert.deepEqual(nativeToolArgs('edit', {path: 'a.txt', edits: [{oldText: 'x', newText: 'y'}, {oldText: 'z', newText: 'w'}]}),
    {file_path: 'a.txt', old_string: 'x', new_string: 'y'})
  assert.equal(nativeToolArgs('bash', {command: 'ls'}), undefined)
  assert.equal(nativeToolArgs('write', {path: 'a.txt'}), undefined)
})

test('changeMeta reports applied hunks, never the requested replacement', () => {
  const meta = changeMeta({path: 'a.txt', before: null, after: 'one\ntwo\n'})
  assert.equal(meta.operation, 'create')
  assert.deepEqual(meta.diffs, [{path: 'a.txt', oldText: null, newText: 'one\ntwo\n'}])
  const multi = changeMeta({path: 'a.txt', before: 'a\nb\nc\nd\ne\n', after: 'A\nb\nc\nd\nE\n'})
  assert.equal(multi.diffs.length, 2)
  assert.equal(changeMeta({path: 'a.txt', before: 'same\n', after: 'same\n'}), undefined)
  assert.equal(changeMeta({path: 'a.txt', before: 'x\n', after: 'y\n', reason: 'size-limit'}), undefined)
})

test('turnChanges compares first before with last after, so a revert is zero', () => {
  const records = [
    {path: '/w/a.txt', before: 'a\nb\n', after: 'a\nB\n'},
    {path: '/w/a.txt', before: 'a\nB\n', after: 'a\nb\n'},
    {path: '/w/new.txt', before: null, after: 'n\n'},
  ]
  const changes = turnChanges(records, {turn: 2, cwd: '/w'})
  assert.deepEqual(changes.summary, {turn: 2, cwd: '/w', total: 1, added: 1, deleted: 0,
    files: [{path: 'new.txt', display: 'new.txt', added: 1, deleted: 0}]})
  assert.equal(changes.diffs[0].hunks.length, 1)
})

test('a discontinuous or failed chain is reported, not merged', () => {
  const chain = [{path: '/w/a.txt', before: 'a\n', after: 'b\n'}, {path: '/w/a.txt', before: 'other\n', after: 'c\n'}]
  assert.deepEqual(failures(chain), [{path: 'a.txt', reason: 'intervening-change'}])
  assert.equal(turnChanges(chain, {turn: 1, cwd: '/w'}).summary.total, 0)
  assert.deepEqual(failures([{path: '/w/x.txt', before: undefined, after: undefined, reason: 'binary'}]), [{path: 'x.txt', reason: 'binary'}])
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test packages/pshermes-hermes-adapter/test/pi-change-evidence.test.js`
Expected: FAIL — cannot find module `../src/pi-change-evidence.js`.

- [ ] **Step 3: Implement the module**

`nativeToolArgs`: `write` requires a string `content`; `edit` requires a non-empty `edits` array of `{oldText, newText}` and maps the first entry (the applied hunks come from meta). Paths stay as given; report paths are relativized later.

`changeMeta`: return `undefined` when `reason` is set or `before === after`; otherwise `{diffs: computeHunks(path, before, after), operation: before === null ? 'create' : 'update', path}`, where `computeHunks` uses the installed `diff` package through `hostModule('diff')`:
`structuredPatch('', '', before ?? '', after, undefined, undefined, {context: 3, timeout: 100})` with empty text terminated by a final `\n` before patching (dsh treats `""` as zero lines and a missing final newline as one terminated line), each hunk `lines` copied in order, one `FileDiff` per hunk with `oldText`/`newText` sliced as the native tool does. `oldText: null` only for `before === null`.

`turnChanges`: group records by path in first-seen order, reject a record whose `before` differs from the previous `after` (`intervening-change`) or that carries `reason`, compare first before with last after, sort files by `display`, and skip paths with no net change. Counts are `+`/`-` line counts. `display` is the workspace-relative slash path: a path that escapes `cwd` makes the whole record a `outside-workspace` failure.

`failures`: relativize paths and list one entry per rejected record or rejected chain link.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test packages/pshermes-hermes-adapter/test/pi-change-evidence.test.js`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/pi-change-evidence.js packages/pshermes-hermes-adapter/test/pi-change-evidence.test.js
git commit -m "feat(adapter): map Pi change evidence to native diff metadata"
```

### Task 2: Production Pi change observer

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/pi-change-extension.js`
- Modify: `packages/pshermes-hermes-adapter/src/pi-rpc.js` (`startPi`)
- Rename/adapt: `packages/pshermes-hermes-adapter/fixtures/pi-file-observer-extension.js` → reuse its snapshot/limits logic; the fixture keeps using the diagnostics scripted provider
- Test: `packages/pshermes-hermes-adapter/test/pi-change-observer.test.js` (new, opt-in on `PSHERMES_PI_CLI`)

**Interfaces:**
- Produces: extension module default export `function(pi)`, loaded by `startPi` as
  `--extension <resolved src/pi-change-extension.js>`; emits
  `details.pshermesChange = {nativeSessionId, toolCallId, path, before, after|undefined, reason?, partial?}`.
- Produces: `startPi({...})` still passes the caller's `cliPath`/model args and no longer adds `--no-extensions`.

- [ ] **Step 1: Write the failing test**

Keep the existing isolated child harness (`fixtures/pi-file-observer-client.mjs`) but add a `--extensions` flag mode so the same assertions run against the production extension file with Pi's ordinary extension loading (a fixture-only extension directory supplies the scripted provider and a denial hook).

```js
test('the production observer captures standard calls without replacing policy', {skip: !process.env.PSHERMES_PI_CLI, timeout: 90_000}, () => {
  // basic/revert/limits cases as in test/pi-file-observer.test.js, via extension: 'src/pi-change-extension.js'
  assert.equal(report.policyDenialObserved, false)
  assert.equal(report.shadowedObserved, false)
  assert.equal(report.reasonForShadowed, 'unrecognised-tool')
  assert.equal(report.extensionCount >= 2, true)
})
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `PSHERMES_PI_CLI=<installed cli.js> node --test packages/pshermes-hermes-adapter/test/pi-change-observer.test.js`
Expected: FAIL — the production extension file does not exist and `startPi` has no extension argument.

- [ ] **Step 3: Implement the extension and loader wiring**

`pi-change-extension.js` reuses the verified capture code: `createWriteToolDefinition`/`createEditToolDefinition` registered with injected operations so capture happens inside Pi's own `withFileMutationQueue`, plus `ignoreBOM: true`, 1 MiB side cap, 8 MiB turn budget, workspace `realpath` confinement, binary/invalid-UTF-8/`not-regular` reasons, and `partial` when `ctx.abort()` or a thrown operation followed a completed write. Identity guard: before capturing, compare the currently registered tool for that name with `pi.getAllTools()` `sourceInfo` and refuse evidence (`reason: 'unrecognised-tool'`) when another extension's definition replaced it after load; never call `getAllTools()` per file. Teardown clears pending evidence on `session_shutdown`.

`startPi`: add `const extension = fileURLToPath(new URL('./pi-change-extension.js', import.meta.url))` and `...['--extension', extension]` to `args`, keeping every caller-supplied flag; do not add `--no-extensions`, `--offline` or any fixture flag.

- [ ] **Step 4: Run the focused tests**

Run: `PSHERMES_PI_CLI=<installed cli.js> node --test packages/pshermes-hermes-adapter/test/pi-change-observer.test.js packages/pshermes-hermes-adapter/test/pi-file-observer.test.js`
Expected: PASS — both the diagnostic and production extension suites.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/pi-change-extension.js packages/pshermes-hermes-adapter/src/pi-rpc.js packages/pshermes-hermes-adapter/fixtures packages/pshermes-hermes-adapter/test/pi-change-observer.test.js
git commit -m "feat(adapter): capture Pi file changes inside native operations"
```

### Task 3: Durable native tool metadata and arguments

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/projection.js` (`recordTool`)
- Modify: `packages/pshermes-hermes-adapter/src/pi-runtime.js` (`tool_execution_start`/`_end` branches)
- Test: `packages/pshermes-hermes-adapter/test/pi.test.js`, `packages/pshermes-hermes-adapter/test/agent.test.js`

**Interfaces:**
- Consumes: Task 1 `nativeToolArgs`, `changeMeta`.
- Produces: `projection.accept('tool.start', {tool_id, name, args, nativeArgs?})` and `accept('tool.complete', {..., meta?})`; `tool/result` event gains `meta` only when defined.

- [ ] **Step 1: Write the failing test**

In `test/pi.test.js`:

```js
test('Pi write results become native diff metadata with native arguments', async () => {
  // drive one write then one edit through the existing fake client
  const [call] = session.events.filter(e => e.type === 'tool/call')
  assert.deepEqual(JSON.parse(call.data.arguments), {file_path: 'n.txt', content: 'a\n'})
  const [result] = session.events.filter(e => e.type === 'tool/result')
  assert.equal(result.data.meta.operation, 'create')
  assert.deepEqual(result.data.meta.diffs, [{path: 'n.txt', oldText: null, newText: 'a\n'}])
  assert.equal(result.data.message.content[0].text, 'Wrote n.txt')
})

test('a generic Pi tool keeps its arguments and has no meta', async () => {
  assert.equal(session.events.find(e => e.type === 'tool/result').data.meta, undefined)
})
```

- [ ] **Step 2: Run and confirm failure**

Run: `node --test packages/pshermes-hermes-adapter/test/pi.test.js`
Expected: FAIL — arguments keep `path`/`content` and no `meta` exists.

- [ ] **Step 3: Implement**

`projection.startTool` accepts `payload.nativeArgs` and records `JSON.stringify(nativeArgs ?? payload.args)`; `recordTool` appends `...(tool.meta ? {meta: tool.meta} : {})` to the `tool/result` data. `pi-runtime` builds `nativeArgs: nativeToolArgs(record.toolName, record.args)` on start and `meta: changeMeta(record.result?.details?.pshermesChange)` on end, keeping the existing text/error/`result_text` behavior untouched.

- [ ] **Step 4: Run and confirm pass**

Run: `node --test packages/pshermes-hermes-adapter/test/pi.test.js packages/pshermes-hermes-adapter/test/agent.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/projection.js packages/pshermes-hermes-adapter/src/pi-runtime.js packages/pshermes-hermes-adapter/test/pi.test.js packages/pshermes-hermes-adapter/test/agent.test.js
git commit -m "feat(adapter): persist Pi change metadata on tool results"
```

### Task 4: Bounded turn evidence store

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/pi-changes-store.js`
- Test: `packages/pshermes-hermes-adapter/test/pi-changes-store.test.js`

**Interfaces:**
- Consumes: `turnChanges` output.
- Produces: `openChangeStore(ctx) -> {putTurn(sessionId, seq, changes), readTurn(sessionId, seq), forget(sessionId), close()}` backed by the installed `dsh-storage-domain` (`pshermes_pi_changes`, version 1, table `turns`).

- [ ] **Step 1: Write the failing test**

```js
test('a turn is stored before it is announced and survives a store reopen', async () => {
  const store = await openChangeStore(ctx)
  await store.putTurn('session-pi-1', 7, changes)
  assert.deepEqual(await store.readTurn('session-pi-1', 7), changes)
  const reopened = await openChangeStore(ctx)
  assert.deepEqual(await reopened.readTurn('session-pi-1', 7), changes)
  await store.forget('session-pi-1')
  assert.equal(await reopened.readTurn('session-pi-1', 7), undefined)
})

test('oversized or foreign evidence is refused instead of truncated', async () => {
  await assert.rejects(store.putTurn('s', 1, {summary: {files: []}, diffs: [{kind: 'text', hunks: [], path: 'x', display: 'x', before: true, after: true, coarse: false, extra: 'y'.repeat(9_000_000)}]}))
})
```

- [ ] **Step 2: Run and confirm failure**

Run: `node --test packages/pshermes-hermes-adapter/test/pi-changes-store.test.js`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement**

Zod schema mirroring `WorkspaceChangesSummary`/`WorkspaceFileDiff` without `cwd` secrets beyond the stored session cwd; total encoded record capped at 8 MiB (reject, do not truncate); `pshermes_pi_changes` domain opened once per plugin and closed by `ctx.effect`. Key by `${sessionId}:${seq}`. `forget` removes every turn of a disposed session.

- [ ] **Step 4: Run and confirm pass**

Run: `node --test packages/pshermes-hermes-adapter/test/pi-changes-store.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/pi-changes-store.js packages/pshermes-hermes-adapter/test/pi-changes-store.test.js
git commit -m "feat(adapter): retain bounded Pi turn change evidence"
```

### Task 5: Announce only evidence-backed turns and serve them

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/pi-changes-service.js`
- Modify: `packages/pshermes-hermes-adapter/src/pi-runtime.js` (`agent_settled` branch)
- Modify: `packages/pshermes-hermes-adapter/src/index.js`, `packages/pshermes-hermes-adapter/dsh-layer.yml`
- Test: `packages/pshermes-hermes-adapter/test/pi-changes-service.test.js`, `packages/pshermes-hermes-adapter/test/native-changes.test.js`

**Interfaces:**
- Produces: `installPiChanges(ctx, {store, sessionQuery}) -> {handle; recordTurn(session, turn, records), dispose()}`.
- Produces: `installChangesBridge(ctx)` plugin entry (isolated realm label `pshermes-native-changes`) that provides `pshermesNativeChanges = {summary, diff}` and a provider entry providing root `workspaceChanges`.

- [ ] **Step 1: Write the failing test**

```js
test('only nonzero evidence-backed turns are announced, after durable storage', async () => {
  await recordTurn(session, 1, [])
  assert.equal(session.events.filter(e => e.type === 'workspace/changes').length, 0)
  await recordTurn(session, 2, [{path: '/w/a.txt', before: 'a\n', after: 'b\n'}])
  const [event] = session.events.filter(e => e.type === 'workspace/changes')
  assert.deepEqual(event.data, {turn: 2})
  assert.equal((await request('/api/changes.summary', session.id, event.seq)).status, 200)
})

test('native and other sessions keep delegating to the official observer', async () => {
  assert.equal(ctx.workspaceChanges.summary('session-native-1', 3), native.summary('session-native-1', 3))
  assert.equal((await request('/api/changes.summary', 'session-pshermes-hermes-1', 4)).status, native.summary('session-pshermes-hermes-1', 4) === undefined ? 404 : 200)
})

test('a store failure appends no event and leaves the turn intact', async () => {
  store.putTurn = async () => { throw new Error('disk full') }
  await recordTurn(session, 3, [])
  assert.equal(session.events.some(e => e.type === 'workspace/changes'), false)
  assert.equal(session.events.filter(e => e.type === 'turn/end').length, 1)
})
```

- [ ] **Step 2: Run and confirm failure**

Run: `node --test packages/pshermes-hermes-adapter/test/pi-changes-service.test.js`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement**

`recordTurn` computes `turnChanges`, returns early when `summary.total === 0`, awaits `store.putTurn`, appends `workspace/changes` last, and on any failure logs and disables its own publication without touching the turn's tool/result events. Integration: `pi-runtime` calls `recordTurn(session, turn, observedRecords)` before `session.append('turn/end', ...)`, collecting records from projection tool results for the turn, and clears per-turn state for aborted/discard flows (evidence stays `partial`).

Layer wiring: `dsh-layer.yml` adds the bridge row and isolates the official observer's service; step 1 of this task includes `dsh --help`/loader tree inspection to obtain the official `workspace-changes` entry id and confirm `isolate: {workspaceChanges: 'pshermes-native-changes'}` is accepted, before writing the patch.

- [ ] **Step 4: Run the focused and installed-SDK suites**

Run: `node --test packages/pshermes-hermes-adapter/test/pi-changes-service.test.js packages/pshermes-hermes-adapter/test/native-changes.test.js`
Expected: PASS — new provider tests and the existing stock-observer tests.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/pi-changes-service.js packages/pshermes-hermes-adapter/src/index.js packages/pshermes-hermes-adapter/src/pi-runtime.js packages/pshermes-hermes-adapter/dsh-layer.yml packages/pshermes-hermes-adapter/test/pi-changes-service.test.js
git commit -m "feat(adapter): serve Pi changed-file summaries through stock routes"
```

### Task 6: Failure, limit and partial-outcome matrix

**Files:**
- Test: `packages/pshermes-hermes-adapter/test/pi-change-evidence.test.js`, `packages/pshermes-hermes-adapter/test/pi-change-observer.test.js`, `packages/pshermes-hermes-adapter/test/pi.test.js`

**Interfaces:**
- Consumes: Tasks 1–5. No new production interface; missing behavior is fixed where the test points.

- [ ] **Step 1: Write the failing tests**

Shared helper in these tests — `metaFor(endRecord)` returns `changeMeta(endRecord.result.details?.pshermesChange)`.

```js
test('denied, failed and partial calls stay distinguishable', async () => {
  assert.equal(metaFor({isError: true, details: undefined}), undefined)
  const partial = metaFor({isError: true, details: {pshermesChange: {path: 'a.txt', before: 'a\n', after: 'b\n', partial: true}}})
  assert.equal(partial.operation, 'update')
  assert.equal(partial.partial, true)
})

test('limits and unsupported targets degrade to a reason, never a card', async () => {
  for (const reason of ['binary', 'size-limit', 'outside-workspace', 'invalid-utf8', 'not-regular', 'turn-limit', 'unrecognised-tool'])
    assert.equal(metaFor({isError: false, details: {pshermesChange: {path: 'a.txt', reason}}}), undefined)
})

test('text edge cases and parallel calls keep their real hunks', async () => {
  // CRLF+BOM edit, file with no final newline, path containing spaces and unicode,
  // and two same-file calls in one turn must each produce the applied diff
  assert.equal(metaFor(crlfEdit).diffs[0].newText.includes('\r\n'), true)
  assert.equal(metaFor(noFinalNewlineEdit).diffs.length, 1)
  assert.equal(metaFor(spacedPathWrite).path, 'dir with space/報告書.md')
  assert.equal(turnChanges([first, second], {turn: 4, cwd: '/w'}).summary.total, 1)
})
```

- [ ] **Step 2: Run and confirm failure**

Run: `node --test packages/pshermes-hermes-adapter/test/pi-change-evidence.test.js packages/pshermes-hermes-adapter/test/pi-change-observer.test.js packages/pshermes-hermes-adapter/test/pi.test.js`
Expected: FAIL on the partial/meta assertions that the current code does not satisfy.

- [ ] **Step 3: Fix only the gaps the tests name**

Carry `partial` into `changeMeta` and the retained record, keep errored-with-no-evidence results meta-free, and record each reason in the turn store as a coverage note that the summary omits.

- [ ] **Step 4: Run and confirm pass**

Run: the same command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/test packages/pshermes-hermes-adapter/src
git commit -m "test(adapter): cover Pi change failure and limit presentation"
```

### Task 7: Real UI, reload and Host-restart verification

**Files:**
- Modify: `packages/pshermes-hermes-adapter/test/client-browser.test.js`
- Create: `docs/verification/2026-10-25-pi-file-change-presentation.md`

**Interfaces:**
- Consumes: the disposable profile/workspace launcher pattern (`verify-pi-webui`, `verify-owned-skill-previews` skills) and the installed CLI entries.
- Produces: browser assertions and an evidence report; no production interface change.

- [ ] **Step 1: Write the failing browser regression**

Add a case that creates a Pi view in a disposable workspace, sends a prompt through a scripted local provider only if the isolated profile allows it, otherwise drives the observer through a fixture command, then asserts: a diff card with `+N -M`, the changed-file summary, opening the historical diff, no user-workspace mutation, and the same evidence after reload. Assert the same turn after an idle Host restart.

- [ ] **Step 2: Run it and confirm failure**

Run: `PSHERMES_BROWSER=1 node --test packages/pshermes-hermes-adapter/test/client-browser.test.js`
Expected: FAIL — no diff card for the Pi view yet.

- [ ] **Step 3: Fix the real cause, not the assertion**

If the card is missing, check in this order: installed layer wiring, `tool/call` argument keys, `tool/result.meta` presence in the durable event, and the route response — each is separately observable.

- [ ] **Step 4: Run the browser case, the full package suite and a native-chat regression**

Run: `node --test packages/pshermes-hermes-adapter/test/*.test.js`
Expected: PASS with only the documented opt-in skips.

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/test/client-browser.test.js docs/verification/2026-10-25-pi-file-change-presentation.md
git commit -m "test(adapter): verify Pi changed-file presentation in the WebUI"
```

### Task 8: Coverage report and tracker update

**Files:**
- Modify: `docs/STATUS.md`, `docs/superpowers/specs/2026-10-25-pi-file-change-presentation-design.md`, `CONTEXT.md` (only if a term changed)
- GitHub: issue #9 checklist and comment

- [ ] **Step 1: Record results per acceptance criterion**

List each spec criterion with its covering test and result, or `not covered` with the reason (`bash`, codemode, custom tools). Include test counts, skips, and the versions of Pi/dsh used.

- [ ] **Step 2: Update the spec status and the issue**

Replace the draft status with the shipped scope, the approved capture policy and the remaining limits; tick only criteria with recorded evidence; leave #5/#6 untouched.

- [ ] **Step 3: Commit**

```bash
git add docs/STATUS.md docs/superpowers/specs/2026-10-25-pi-file-change-presentation-design.md CONTEXT.md
git commit -m "docs: record Pi changed-file presentation evidence"
```
