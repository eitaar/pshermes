# Central Codex OAuth Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give pshermes an independent Codex login and one durable credential authority consumed by native Pi, Hermes and dsh, without using standalone Pi's grant.

**Architecture:** One private auth Module owns the grant, serialized refresh, generation checks and redacted status. Native credential Adapters preserve each Harness's inference; a contract gate must settle their actual Interfaces before production integration is planned. No inference gateway or new daemon.

**Tech Stack:** Node ESM, existing `node:test`/native fixture infrastructure, pinned Pi AI 1.4.0 OAuth, protected files and cross-process exclusion, existing dsh WebUI/Gateway, native Pi Provider extension and Hermes credential-helper candidate.

**Spec:** [Approved-for-planning design](../specs/2026-10-31-central-codex-auth-design.md), [source research](../../research/2026-10-31-central-codex-auth.md), [canonical tracker #20](https://github.com/eitaar/pshermes/issues/20). The owner subsequently authorized Native inline implementation. Real login and rollout remain separately gated. Task 1 is now [BLOCKED by native/provider contracts](../../verification/2026-10-31-codex-native-contract.md); Tasks 2–4 have not started. The owner superseded the earlier [request-time experiment](2026-10-31-codex-request-renewal-contracts.md) on 2026-11-01: use Adapter admission at session start/resume and before each input, without native source changes. The new offline admission mechanism passes on unchanged native sources; real Adapter/Gateway integration and the independent provider/stopped-owner gates remain unresolved. Historical per-request/native-patch requirements below are superseded by this amendment, not delivery prerequisites.

## Provider-contract discovery — implementation hold

[Official SIWC research](../../research/2026-11-01-chatgpt-plan-supported-flow.md)
now documents application-owned dynamic registration and requires public
`api.openai.com/v1/responses`, not the fixed Codex client/backend-api route
assumed in this plan. Existing native tests retain their measured boundaries;
actual Hermes/Pi Adapter cases also pass after `e252aa9`, but do not prove SIWC
compatibility. The owner approved the
[SIWC amendment](../specs/2026-10-31-central-codex-auth-design.md#approved-supported-flow-amendment--2026-11-01)
for design/dummy verification. The [native compatibility supplement](2026-11-01-siwc-native-compatibility.md)
is authoritative for that stage; older fixed-Codex client/endpoint/device-flow
instructions below are historical where conflicting. The offline SIWC slice now
passes 17/17 after acceptance-oracle review corrections: Pi/dsh use existing native support; Hermes uses an external Provider
for body shaping and missing-terminal refusal, without source patches. Native
tool continuation passes. The subsequent fixture-wrapped actual dsh Controller/
Gateway admission slice passes 5/5 after parent-led RED→GREEN correction of
independent-review history-oracle/disposal findings, without independent
reapproval; this is not physical-browser or production auth delivery. Hermes/Pi SIWC warm-token adoption,
production storage and plugin admission remain open. A separate-process dummy
publication slice passes 21/21 with actual filesystem locks/ACL readback/native
consumers after parent-led RED→GREEN correction of the independent review's P1
persisted-rotation oracle gap, without independent reapproval. It does not authorize product storage or
establish power-loss safety/production deadlines. Current owner Pi1.5 is also not
qualified; pinned regression checks use an isolated real1.4 root. Do not execute Tasks 2–4 against the old candidate. Stopped-Host ownership
and secure login/ID-token verification remain independently unresolved.

The [2026-11-02 release-gate assessment](../../research/2026-11-02-siwc-release-gates.md)
freezes the next approval conditions: one active account does not eliminate
required separate saved registrations/account controls; existing Pi1.4/1.5 auth
source does not supply verified returning identity; no supported managed-Host
absence/lifetime contract is yet established. Approve the concrete remaining
security/lifecycle design before implementing those product interfaces. This
note neither expands the account-execution scope nor authorizes login/rollout.

## Global Constraints

- “Codex is a provider/model offering, **not** another Harness or Codex CLI Agent Loop.”
- “Native inference, tools, session ownership and canonical histories stay with each Harness.”
- “Standalone Pi and its auth/settings files are not touched.”
- “No arbitrary credential commands, OAuth client IDs, redirect URIs, auth URLs, aliases or token-bearing proxy endpoints may come from YAML/browser input.”
- “Preflight performs no refresh/network probe.”
- Check current access auth at **session start/resume and immediately before each user input**, centrally refreshing only when needed. Do not modify Hermes source. Native requests consume the admitted access snapshot; expiry inside an admitted long tool loop is outside this slice's automatic-renewal guarantee. Routine renewal must not require user re-login, manual restart or a new conversation.
- “Local logout is not OpenAI-side revocation and cannot recall access tokens already used by an accepted native request.”
- Canonical OAuth provider: `openai-codex`; wire API: `openai-codex-responses`; native endpoint: `https://chatgpt.com/backend-api`; reuse Pi AI **1.4.0** OAuth, not invented wire authentication.
- Canonical private store: adjacent `oauth.json`; API-key secrets remain in adjacent `.env`. POSIX directory/file `0700`/`0600`; restrict Windows ACL before writing secret bytes.
- Maximum login flow lifetime: **ten minutes**, shortened by provider expiry. Helper's whole lock-plus-refresh deadline: **12 seconds**, below Hermes' native **15 seconds**.
- Execute on a new isolated branch from current main, at least `a4e4823461edb081ad8a09e9239845645a74cb57`. Avoid the dirty original checkout and unconfirmed researcher's worktree.
- Real login, refresh against OpenAI, inference, credential migration, owner-profile restart and deployment require separate authorization. Task tests use dummy credentials/intercepted outbound calls only.

## Review Focus

1. A rotated token response lost before commit must never cause another process to reuse the old refresh token (Tasks 2–3).
2. A stale login/refresh/lock holder must not overwrite a newer generation or resurrect logout (Tasks 2–3).
3. Native status/catalog/initialization must not secretly refresh, leak tokens, report wrong subscription semantics or consult standalone Pi (Task 1).
4. Native caches must adopt renewed access before the next admitted input; replaced/logout generations refuse at session/input admission. Writing a snapshot file alone is not proof of live adoption (Task 1 and mandatory integration supplement).
5. Disabled-provider bootstrap, malformed secret inputs, broken permissions and private artifacts must not turn into partial startup or secret-bearing output (Tasks 2–4).

---

## Scope: executable first stage, gated second stage

This is deliberately **not** a claim that all three native Adapters are known implementable. Tasks 1–4 are the bounded contract/core/CLI stage. They yield a tested private auth Module and explicit evidence, not a working three-Harness rollout. Production native integration and WebUI are a **mandatory second-stage plan**, written after Task 1's native contracts pass; the exact deliverables and acceptance below constrain that supplement. Do not silently skip an unavailable Harness, weaken metadata-only reads or replace native inference to pass the gate.

The independent [manual-Hermes plan](2026-10-31-manual-hermes-model-controls.md) can be executed/reviewed separately. It fixes the existing River journey without waiting for OAuth.

## File structure

All implementation paths are relative to `packages/pshermes-hermes-adapter/` unless otherwise stated.

| File | Responsibility |
| --- | --- |
| `test/codex-native-contract.test.js` | Opt-in installed-native contract gates, no real credentials/network |
| `fixtures/codex-native-contract.mjs` | Isolated native execution/transport interception with fake auth |
| `src/codex-auth-store.js` | Private canonical schema, exclusive transaction and durable publication |
| `src/secret-file.js` | Only genuinely shared permission-before-write/atomic-publication primitive extracted from existing generator |
| `src/codex-auth.js` | Four-operation auth Interface; generation and refresh-attempt lifecycle |
| `src/codex-oauth.js` | Pinned SDK loading, native interaction adaptation, redacted error classification |
| `src/codex-auth-cli.js` | Bootstrap/repair login/status/logout using the same auth Module |
| `src/startup.js` | Dispatch `auth` before full model preflight; old startup path unchanged |
| corresponding `test/codex-auth*.test.js` | Store/module/CLI verification via the same Interfaces as callers |
| root `.gitignore`, adapter `package.json`/lockfile | Secret artifact exclusion and only verified, exact required SDK dependencies |

Do not export an auth-token command as a user-facing CLI. A future Hermes helper is a private native Adapter, not a public browser endpoint or bearer-export feature.

### Task 1: Prove native consumption and provider contract; freeze the integration Interfaces

**Current checkpoint:** Three new admission-only cases passed against unchanged installed Pi/dsh/Hermes after a three-failure RED. Run `test/codex-admission-contract.test.js` with `PSHERMES_CODEX_CONTRACT=1` and the explicit installed paths. This is a mechanism spike: session/input checks live in the fixture, not production Adapters; no real Gateway/RPC resume or concurrency proof exists yet. The older 23-case request-time suite and copy-only patch are retained historical experiments. Do not repeat patch adoption or infer that all of Task 1 is complete; retain actual Adapter/Gateway adoption, provider-use and stopped-owner gates.

**Files:** Modify `test/codex-native-contract.test.js`, `fixtures/codex-native-contract.mjs`, `fixtures/codex-hermes-client.py`, and `docs/verification/2026-10-31-codex-native-contract.md`.

**Interfaces:** Existing fixture-only `probeCodexContract({harness, mode})`, with `reference`, `record`, `client`, and planned `renewal` modes. Use fixture-owned dummy credentials only, never caller-supplied tokens/endpoints. The supplement specifies measured counters and exact native signatures. Metadata may read an access-only committed snapshot, but may not call refresh-capable central `resolve` or a provider. Actual outbound network is intercepted/forbidden.

- [ ] **Step 1: Write failing exact native contract assertions.**

Test names: `Codex catalog inspection never resolves or refreshes live auth`, `native Pi preserves Codex subscription and direct transport`, `native dsh consumes central request auth without an explicit protocol override`, `native Hermes callable key reaches Codex account headers without app-server`, and `new-turn admission rejects a stale cached grant generation`.

```js
assert.equal(catalog.refreshCalls, 0)
assert.equal(catalog.dispatchCalls, 0)
assert.equal(pi.nativeApi, 'openai-codex-responses')
assert.equal(pi.subscription, true)
assert.equal(dsh.nativeProvider, 'openai-codex')
assert.equal(hermes.dispatchCalls, 0) // payload captured before real send
assert.equal(staleGeneration.nativeTurnAccepted, false)
```

Intercept Pi/SDK native transport with a fake account-bound token. Assert exact backend host/account headers and the central-selected model, native reasoning mapping and no forced Off where unsupported. Observe `listModels` separately from `prepareCall`/stream. Test two token epochs in a long-lived native consumer, and generation change while the native credential is cached. Assert no copied grant file and no `codex app-server` child. Any fixture access to the owner's auth/settings paths is a hard failure.

- [ ] **Step 2: Run RED with installed checks explicitly enabled.**

Run: `PSHERMES_CODEX_CONTRACT=1 node --test packages/pshermes-hermes-adapter/test/codex-native-contract.test.js` with the existing explicit installed Pi/dsh/Hermes paths supplied. Expected: assertions expose missing fixture/bridge behavior, not an accidental real network attempt. An unavailable installation or skipped case is an unresolved gate, never PASS.

- [ ] **Step 3: Implement only disposable fixture Adapters and collect the evidence.**

Use installed public Interfaces: Pi `registerProvider(Provider)`, dsh native credential/reference/record Seams and built-in provider reuse, Hermes `key_cmd`/`codex_responses`. Do not patch installed packages. Test whether read-only dsh catalog and real request resolution can be separated; if the wrapper cannot satisfy both, document the smallest upstream check/resolve hook needed. Do not assume a wrapped `apiKey` method preserves Pi subscription metadata; assert it. Provider/library names and APIs must match observed versions.

- [ ] **Step 4: Freeze the gate report.**

Re-run the exact command. Expected: every chosen native path passes without refresh/inference against a live provider. Record candidate rejected paths, exact working signatures, version/load contract, permissions/cache semantics and assertions. Also identify a reliable managed-Host owner/absence Interface for stopped CLI mutation. The deployed release's private operator `owner.json` is not a general product rendezvous contract; if native supported owner identity cannot establish absence, the core CLI remains blocked until a narrowly scoped owned-lifetime marker is designed and approved. Independently document what OpenAI's client-registration/use contract establishes; community source/public client ID is not approval. If any required native or provider contract is unresolved, mark Gate 1 **BLOCKED** and do not continue production/native work. Return the concrete result to the owner; no architecture pivot by guess.

- [ ] **Step 5: Commit the contract-only artifact.** Suggested message: `test: establish native Codex credential integration contracts`. Do not mark #20 delivered or create native OAuth configuration.

### Task 2: Durable canonical OAuth store

**Files:** Create `src/codex-auth-store.js`, `src/secret-file.js`, `test/codex-auth-store.test.js`; modify `src/model-configuration.js` only for a genuinely reusable private secure-publication helper, root `.gitignore`, and package-content test coverage.

**Interfaces:**

- `openCodexStore({directory, now, lockTimeoutMs}) -> {read(), transaction(fn, {signal, deadlineMs}), withLogin(fn, {signal})}`. `withLogin` takes a separate non-stealing installation-wide login lock for the interactive flow and final commit; a competing login rejects immediately before calling the provider. It does not block status/refresh/logout. Always acquire login exclusion before a credential transaction, never reverse the order.
- `read() -> StoreState` is metadata/validation only and must not create a missing store or take a refresh action. Missing file yields `{version:1, generation:null, credential:null, attempt:null}`.
- `transaction(fn, options)` acquires exclusive cross-process ownership, reads latest `StoreState`, then invokes `fn(tx)`. `tx.state` is the latest validated state and `await tx.commit(nextState)` durably publishes a validated state while retaining ownership. Multiple commits are allowed **inside** that one transaction (refresh marker then result). Return `fn`'s result only after all commits it awaited succeed.
- `StoreState`: `{version:1, generation:string|null, credential:OAuthCredential|null, attempt:{id:string,generation:string,startedAt:number}|null}`. Logout persists a new generation with null credential, not an absent file. All IDs are generated UUIDs, timestamps finite integers; credential shape must include nonempty access/refresh, numeric expiry and verified provider account metadata. Unknown schema fields reject rather than leak through status.
- An attempt left by a previous failed process is uncertain. Operator repair may replace it only through a fresh login after confirming no live owner; never clear it merely because time elapsed.

**Lock decision:** prefer a verified existing lock package only if it can guarantee no automatic stale takeover. Otherwise use the standard exclusive-directory primitive with no automatic stealing, a bounded wait, an owner nonce, and explicit stopped-owner repair documentation. A paused holder must never resume after a guessed lease expiry and commit over another writer. This deliberately trades automatic crash recovery for safe refusal; no new lock dependency for a few lines. A crashed holder can block future operations until manual stopped repair. Never delete another process's lock automatically.

- [ ] **Step 1: Write failing store tests.** Names: `two processes serialize one store transaction`, `permission failure occurs before secret bytes are written`, `failed rename keeps the old store and rejects`, `crashed attempt survives restart and refuses silent recovery`, `paused lock holder is never stolen`, `unsafe owner symlink schema and oversized vault refuse`, `package excludes OAuth vault and staging artifacts`.

```js
assert.equal(overlappingTransactions, 0)
assert.equal(readBeforePublish.generation, '11111111-1111-4111-8111-111111111111')
assert.equal(markerAfterRestart.attempt.id, attemptId)
assert.equal(secretWriteBeforePermissions, false)
assert.equal(returnedSuccessOnCommitFailure, false)
assert.equal(automaticallyRemovedForeignLock, false)
```

Use real child processes/temporary directories for exclusion, injected publication failures for permission/write/fsync/rename, and Windows-native ACL checks on Windows. Refuse group/other-readable input on POSIX, owner mismatch, symlinked vault/parent, malformed JSON/duplicate unexpected structure and store files larger than 64 KiB. Keep secret file primitives private and test existing configuration publication still preserves its error/refusal behavior.

- [ ] **Step 2: Run RED.** Run `node --test packages/pshermes-hermes-adapter/test/codex-auth-store.test.js`; expect the missing store Interface/new safety assertions to fail.

- [ ] **Step 3: Implement the store and minimal shared secret writer.** Stage beside the target with create-exclusive permissions, restrict ACL before writing, sync and atomic rename; no fallback to memory/direct overwrite. Re-read/commit while holding the same exclusive transaction. Implement login exclusion with the same private lock primitive under a distinct name; test that refresh/status/logout do not wait for the interactive login lock. Do not place secret bytes in lock owner metadata. Add precise ignores for the vault and staging names without overwriting unrelated ignore rules.

- [ ] **Step 4: Run GREEN.** Run the store tests plus `node --test packages/pshermes-hermes-adapter/test/model-configuration.test.js`. Expected: zero failures; existing generated-file guarantees remain intact. Package dry-run must contain no store, marker, credentials, lock/private fixture artifacts.

- [ ] **Step 5: Commit.** Suggested message: `feat: add durable central Codex credential storage`.

### Task 3: Four-operation login/refresh/generation Module

**Files:** Create `src/codex-auth.js`, `src/codex-oauth.js`, `test/codex-auth.test.js`; add exactly pinned SDK dependency and lockfile only if the Gate 1 ESM loading decision requires it.

**Interfaces:** Preserve design `createCodexAuth({directory, oauth, store, now}) -> {status, login, resolve, logout}`. All methods return promises.

- `status() -> {state:'signed-out'|'stored'|'reauth-required', generation:string|null, expiresAt?:number}`. No network, no token/account claims/raw error readback. Pending-login/apply-required are controller/UI states, not a second persisted credential store.
- `login({interaction, method:'device_code'|'browser', signal, expectedGeneration}) -> PublicAuthStatus`. Use `store.withLogin` for one pending flow per installation, including competing CLI processes; perform interactive authorization outside the credential transaction lock, then commit only if current generation still matches. Generate a new UUID only on successful commit. Failed/cancelled login retains the existing grant/attempt.
- `resolve({expectedGeneration, minimumValidityMs=300000, signal}) -> {apiKey:string, expiresAt:number, generation:string}`. Require a non-null exact adopted generation, validated credential, no prior attempt; include the whole operation in a 12-second deadline. Future native projection must enforce the fixed provider endpoint, not allow arbitrary recipients.
- `logout({expectedGeneration}) -> PublicAuthStatus`. Serialize with refresh; generation compare-and-replace, new tombstone UUID, no OAuth network revocation promise.
- `loadCodexOAuth() -> OAuthAuth` in `codex-oauth.js` loads the exact Gate 1 verified SDK and redacts all thrown provider bodies. Implement method selection by answering the native first typed `select` prompt with the explicit requested method; pass `{agentName:'pshermes'}` to native login. Never invent an unsupported `oauth.login(...,{method})` option.

- [ ] **Step 1: Write failing fake-OAuth tests through the four-method Interface.**

Names: `status reads neither native auth files nor network`, `cancelled login preserves the stored grant`, `late login cannot resurrect logout`, `parallel expired resolutions refresh once`, `unknown refresh outcome persists refusal without replay`, `failed rotated-token commit never returns access auth`, `pre-dispatch lock timeout leaves an untouched valid grant`, `ordinary refresh preserves generation`, `logout rejects a stale adopted generation`, and `two CLI processes cannot start competing native logins`.

```js
assert.equal(refreshCalls, 1)
assert.equal(first.generation, adoptedGeneration)
assert.equal(second.apiKey, first.apiKey)
await assert.rejects(() => auth.resolve({expectedGeneration: oldGeneration}), /adoption required/)
assert.equal(afterFailedCommit.state, 'reauth-required')
assert.equal(statusJson.includes(fakeRefreshToken), false)
```

Also add `successive model calls in one turn renew under the same account and generation`: fake time crosses the 300000-ms validity margin between resolves; the first token and refreshed token differ but the verified account and adopted generation remain equal. Assert one central refresh, no native refresh and zero returned auth after publication failure. Account replacement is a separate generation-change refusal, not a normal refresh fixture.

Also assert no automatic retry after network ambiguity or 429, no reuse after aborted request, preserved old grant on login failure, another process seeing the marker cannot return cached auth, lock loss cannot report success, signal cancellation before dispatch makes zero token calls, and SDK error bodies/codes cannot escape into user output. Choose fake generation IDs that satisfy the store schema.

- [ ] **Step 2: Run RED.** Run `node --test packages/pshermes-hermes-adapter/test/codex-auth.test.js`; expect new Interface/state assertions to fail, without actual login/refresh.

- [ ] **Step 3: Implement locked refresh and compare-generation writes.** Inside `store.transaction`: return a sufficiently valid token without network; otherwise commit the attempt marker, call native refresh once, validate/commit the result and clear marker, then return access material. On any post-dispatch ambiguity leave the marker and throw a redacted reauth-required error. Do not rely on SDK private string errors to decide replay is safe. A known retry-after is reported, not automatically slept/retried. Hold exclusion through publication; a read of an in-flight marker may conservatively report reauth-required but must not start a second refresh. Login completion/logout use the same transaction and expected-generation comparison.

- [ ] **Step 4: Run GREEN and concurrent process tests.** Run `node --test packages/pshermes-hermes-adapter/test/codex-auth.test.js packages/pshermes-hermes-adapter/test/codex-auth-store.test.js`. Expected: zero failures, one refresh for concurrent expired callers, restart after ambiguous commit refuses without network. No native credential file has been created.

- [ ] **Step 5: Commit.** Suggested message: `feat: centralize Codex login refresh and logout authority`.

### Task 4: Stopped CLI bootstrap and repair path

**Files:** Create `src/codex-auth-cli.js`, `test/codex-auth-cli.test.js`; modify `src/startup.js`, and document the CLI in `docs/central-model-configuration.md` with explicit not-yet-integrated native status.

**Interfaces:** `runAuthCommand(args, {auth, assertStopped, interaction, stdout, stderr}) -> {exitCode}`; `runCli(args,deps)` dispatches an initial `auth` subcommand before calling existing startup parsing. Existing `runStartup` export/behavior remains available unchanged.

Commands: `pshermes auth status openai-codex --config-dir DIR`; `pshermes auth login openai-codex --config-dir DIR --method device_code|browser --stopped`; `pshermes auth logout openai-codex --config-dir DIR --stopped`. Require an absolute canonical directory and exact provider/method; never accept token/client-ID/endpoint/command parameters. `status` is read-only and needs no stopped assertion. Mutation requires explicit acknowledgement **and** known managed-owner absence; missing acknowledgement or an unverified active owner refuses, it does not stop it. Manual stale-lock repair is documented, not an automatic lock-stealing command.

- [ ] **Step 1: Write failing subprocess/dispatch tests.** Names: `auth login bypasses missing-grant model preflight`, `status is redacted and read-only`, `auth mutation requires stopped acknowledgement and verified no owner`, `invalid provider method path or raw credential flags refuse`, `old startup arguments still use full preflight`, `failed login never prints a credential`.

```js
assert.equal(preflightCalls, 0) // auth command
assert.equal(loginCalls, 1)
assert.equal(stdout.includes(fakeAccess), false)
assert.equal(exitCodeWhenOwnerRunning, 1)
assert.equal(launchCalls, 0)
```

Native device code/verified authorization URL may appear only in the explicitly requested interactive flow, not persistent logs/status; do not auto-launch a browser during tests. Pipe fake interactions; reject raw arbitrary URL/manual input except the requested native typed interaction. Test Windows paths with spaces/quotes without shell invocation.

- [ ] **Step 2: Run RED.** Run `node --test packages/pshermes-hermes-adapter/test/codex-auth-cli.test.js`; expect dispatch/bootstrap failures for the unimplemented auth command.

- [ ] **Step 3: Implement auth dispatch before startup parsing using Task 3.** Reuse native stopped-owner checks/rendezvous plus the owned Host record verification frozen by Gate 1; do not infer “stopped” from no Hermes backend alone. Abort pending interaction on process exit/SIGINT; never log raw SDK failures. Do not register Codex models or write generated runtime files on login.

- [ ] **Step 4: Run GREEN.** Run the CLI/auth/store suites and existing configuration tests; then `node --test packages/*/test/*.test.js` with explicit installed checks. Report exact skips and `git diff --check`, package dry-run and changed-path LSP. CLI success means a stored grant only, not three-Harness readiness.

- [ ] **Step 5: Commit and stop at the stage gate.** Suggested message: `feat: add stopped central Codex auth commands`. Obtain review of the contract/core/CLI stage before a PR; do not activate it in the owner profile.

## Mandatory second-stage integration plan (not executable tasks yet)

Once Task 1 produces exact working native signatures, write a separate plan using those signatures and reviewed contract artifacts. Do not replace this section with invented implementations now. It must implement all of the following before #20's OAuth journey can be accepted:

1. **Registry/projection:** mutually exclusive API-key vs `{auth:{type:'oauth'}}` schema, central vault read as a stale-input guard, fixed native Codex protocol handling, per-Harness exclusions/defaults/reasoning and deliberate shadow refusal. Update every API-key env collection (`startup.js`, `index.js`, generator) to filter non-API-key providers; never introduce an `undefined` environment key. No OAuth token dotenv copies, no unsupported explicit dsh protocol, no forced Off. Enabled missing/uncertain OAuth refuses publication globally; disabled/not-yet-registered OAuth allows login/bootstrap. The canonical model catalog stays registry-owned, not silently synced from remote/native discovery.
2. **Native consumers:** resolve centrally at session start/resume and immediately before each input in the existing pshermes Adapters, then publish access-only snapshots. Native reads do not refresh, and no Hermes source patch is adopted. Prove actual Gateway/RPC adoption and exact model/provider/effort/history retention; file publication or a direct native model-switch probe alone does not satisfy this. Internal tool-loop renewal is not guaranteed. The managed-only Pi extension coexists with change observer/native extensions; dsh metadata reads are refresh-free; any private Hermes helper uses a 12-second total deadline and access-auth/expiry-only captured output. Preserve subscription/account metadata, trusted absolute-path quoting, provider identity and direct transport; no routine restart. Clear/conflict-check only managed shadows, preserve unrelated credentials and standalone Pi.
3. **Admission:** a provider-scoped controller atomically checks busy status/takes a hold when starting a WebUI replacement/logout; no new Codex turns can start during the flow. Cancellation releases a hold only if generation is unchanged. Committed login/logout invalidates adopted native generations; cached credentials cannot admit new turns until explicit safe application/restart. Cover native dsh sends, owned followup, slash commands that may infer and background native request entry points—not only credential resolution. Do not intercept/replace another Agent Loop or promise to revoke already-dispatched requests. If the native seams cannot enforce this, stop for a design change.
4. **Auth routes/card:** existing origin/owner authentication, exact Origin/CSRF validation, bounded bodies, no-store, one pending flow per provider/installation, owner-bound flow IDs, max ten minutes/provider expiry, cancellation/disposal and discarded late completion. CLI and Host coordinate mutation through the same store/generation; CLI refuses a live owner. Device-code and browser-PKCE are explicit user choices. Preserve SDK state validation and temporary registered loopback handling. Native manual-answer routes exist only with a real supported typed prompt; never persist sensitive answers in browser storage. No public credential-export endpoint or passwords/MFA collection.
5. **Bootstrap and apply UX:** small global pshermes auth card only, not a second app/full Phase 3 dashboard. Initial login stores a grant without changing the registry/defaults. Model registration/application remains the explicit stopped workflow. Display stored vs apply-required vs reauth-required honestly; no inference entitlement claims, no restart/fallback automation.
6. **Acceptance:** API-key regressions, full installed/browser tests with fake auth; owner-operated real login and explicit idle deployment only after separate permission. Protect backups, verify installed immutable files, existing history prefixes and standalone Pi unchanged. Require independent Standards/Spec review and preserve all remaining provider-contract/entitlement limits. Combine with the independent manual-Hermes plan for the final stock-picker Codex journey.

The second-stage plan must name exact files/functions/tests after Gate 1; until then #20 stays `needs-info` for feasibility, not design approval. A blocked contract stage is a useful result, not permission to ship Pi-only or copy refresh tokens.

## Self-review and handoff

- Spec §§1–5: Tasks 1–3; §6 CLI: Task 4; §6 WebUI and grant admission: mandatory second stage; §7 native integration: Gate 1 plus second stage; §8: separate Hermes plan; §§9–10 review/provider gates retained.
- Shared Interface check: `StoreState`, `tx.commit`, `store.withLogin`, `PublicAuthStatus`, generation semantics and CLI `runAuthCommand` agree across these tasks. Fixture Interfaces are test-only.
- Five Review Focus classes require first-stage tests. The admission-only fixture establishes feasibility without a native patch, not real Adapter/Gateway acceptance; production admission and durable auth integration still require second-stage acceptance.
- The owner selected Native inline execution. Task 1 produced a red contract gate; no real auth operation or product auth implementation has been performed. Recommended order: complete unchanged-native Adapter/Gateway admission verification and independent feasibility gates, then core and the frozen integration supplement if the gate passes. Hermes correction adoption is not in scope.
