# Codex Request-Time Renewal Contract Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The owner already selected Native inline execution; do not ask again.

**Status — superseded 2026-11-01:** The owner chose Adapter checks at session start/resume and before each input, without native source modifications. This document preserves the earlier experiment and its results only; its per-model-request requirement and native-patch delivery are no longer the active plan. Do not execute further patch adoption from it. See the [current design amendment](../specs/2026-10-31-central-codex-auth-design.md#current-owner-amendment--2026-11-01) and [admission checkpoint](../../verification/2026-10-31-codex-native-contract.md#adapter-admission-amendment--2026-11-01).

**Historical goal:** Prove that each existing Harness can obtain current central access auth before every model API request, including calls after tool execution, without native refresh ownership or manual restart.

**Architecture:** Keep one central refresh authority and each Harness's native transport/Agent Loop. Probe installed native extension points with a disposable fake authority before implementing the durable core. This plan finishes the blocked Task 1 of the [central auth plan](2026-10-31-central-codex-auth.md); it is not a claim that its production integration is ready.

**Tech Stack:** Node `node:test`, Pi AI/coding-agent 1.4.0, dsh/llm-pi-ai 0.2.1-rc.3, Hermes d923a5e, installed full-dependency Python, native provider extensions and intercepted HTTP.

**Spec:** [Owner-confirmed design §§5–7](../specs/2026-10-31-central-codex-auth-design.md), including the per-request renewal interview. [Prior negative evidence](../../verification/2026-10-31-codex-native-contract.md) remains historical and must not be erased.

**Execution scope amendment:** after the selected Hermes auxiliary path failed,
the owner approved a correction experiment in a disposable source copy only.
See the [verification report](../../verification/2026-10-31-codex-native-contract.md#disposable-hermes-correction--verified-not-installed)
and its replayable patch. This does not authorize editing the installed native
package, adopting a production fork, real authentication or rollout. Copy-only
passing tests do not clear the installed-native gate. The subsequent owner `go`
authorized real native Hermes tool-loop and primary initialization-fault probes
in that copy. Their tested source correction additionally declares mandatory
client setup for auth-enforcing profiles; it remains an unadopted proposal, not
an installed capability or a production API decision.

## Global Constraints

- “Codex is a provider/model offering, **not** another Harness or Codex CLI Agent Loop.”
- “Native inference, tools, session ownership and canonical histories stay with each Harness.”
- “Standalone Pi and its auth/settings files are not touched.”
- “Preflight performs no refresh/network probe.”
- pshermes alone refreshes; native consumers receive no refresh token or independent rotating grant.
- Check before every native model API request, not only in `runtime.js`/`pi-runtime.js` user-turn `submit()`.
- Routine same-account renewal needs no user re-login, runtime restart or registry publication. Login/account replacement/logout remain deliberate separate operations.
- Refresh failure blocks the next model request without automatic prompt replay. No new daemon, inference proxy, installed-package edits or native Agent Loop replacement.
- Use fixed Codex endpoint/protocol. Provider aliases, helper commands, endpoint overrides and real credentials are never test input from YAML/browser/environment.
- Real login, live refresh, provider inference, native migration and owner-profile deployment require separate permission.
- Fake minimum validity is **300000 ms**; whole central resolve deadline is **12000 ms**. These match the core plan, not new user-facing configuration.

## Review Focus

1. A later tool-loop request must observe time/expiry even if the previous request used a cached bearer (all tasks).
2. Two consumers reaching the same expiry must share one central refresh, not race independently (Task 2).
3. A cached native client must refuse a replaced grant, including auxiliary/direct request entry points (Tasks 1–3).
4. Authorization and account headers must come from the same resolved credential and only reach the fixed HTTPS endpoint (Tasks 1, 3).
5. Metadata reads may read a committed access snapshot but must never call refresh-capable central resolution or dispatch network requests (Tasks 1–3).

---

## Scope and shared fixture Interface

Only modify these files unless an executed test establishes a specific need:

| File | Responsibility |
| --- | --- |
| `packages/pshermes-hermes-adapter/fixtures/codex-native-contract.mjs` | Temporary process isolation, real Pi/dsh execution, fake clock/central authority, result collection |
| `packages/pshermes-hermes-adapter/fixtures/codex-hermes-client.py` | Real Hermes provider/client construction and HTTPX capture |
| `packages/pshermes-hermes-adapter/test/codex-native-contract.test.js` | Positive native acceptance plus explicit rejected-path characterization |
| `docs/verification/2026-10-31-codex-native-contract.md` | Versioned observations, exact signatures, limits and remaining gates |

Extend the existing test-only `probeCodexContract({harness, mode})` with mode `renewal`.
Retain `reference`, `record`, and `client` probes as rejected-path evidence; they are not production choices.
In the existing JS fixture, Task 1 adds private `createProbeAuthority({now, refresh}) -> {status, resolve, readAccessSnapshot, replaceGrant, stats}` for Tasks 1–2. `now() -> number` is the fake clock; `refresh() -> Promise<{apiKey, expiresAt}>` counts the one serialized fake renewal. `status() -> Promise<{state:'stored'|'reauth-required', generation, expiresAt}>` never resolves access auth. `resolve({expectedGeneration, minimumValidityMs=300000, signal}) -> Promise<{apiKey, expiresAt, generation}>` uses the planned core Interface; `readAccessSnapshot() -> {apiKey, expiresAt, generation}|undefined` never refreshes. `replaceGrant() -> void` changes the fake adopted generation for refusal tests. Generation starts at `11111111-1111-4111-8111-111111111111` and replacement uses `22222222-2222-4222-8222-222222222222`. `stats` contains measured counters only. The Python fixture mirrors these test-only semantics; no product auth/store Module is created. Native consumers receive only `{apiKey, expiresAt, generation}`. Fixture tokens have one fixed fake account and two distinct access-token values. **Routine token epochs must not switch accounts**; the earlier probes' account-changing epochs tested low-level reconstruction only. Grant replacement is a separate scenario that changes generation and refuses the old adopter.

Return sanitized counters/booleans, not token values:
`{requestChecks, centralRefreshCalls, nativeRefreshCalls, snapshotReads, metadataResolveCalls, transportCalls, requests:[{url, bearerMatches, accountMatches, model, reasoning}], subscription, sameSession, promptSubmissions, restartCalls, refusedAfterGrantChange}`.
Selected-path tests include the following assertions (plus the task-specific checks below):

```js
assert.equal(result.centralRefreshCalls, 1)
assert.equal(result.nativeRefreshCalls, 0)
assert.equal(result.metadataResolveCalls, 0)
assert.equal(result.restartCalls, 0)
assert.equal(result.refusedAfterGrantChange, true)
```

Counters must measure executed calls, not be hardcoded success flags. Fake time starts at `0`; token A expires at `600000`; move time to `400000` between native requests so B is required. Expiry changes between calls within one native operation/loop, without another user submit. Record failed-renewal and changed-generation refusals separately.

Historical negative tests can become passing characterization tests of a rejected path, but every selected-path acceptance remains mandatory and non-skipped when opted in. Do not call the whole gate green merely by deleting the previous failing assertions. A native credential-reference read is not automatically central refresh: distinguish `snapshotReads` from `metadataResolveCalls`.

### Task 1: Prove native Pi request-time auth without a synthetic stored grant

**Files:** Modify the three JS files above and the verification report.

**Interfaces:** Consume native `registerProvider(Provider)` / `ModelRuntime.registerNativeProvider(Provider)`, `Provider.auth.apiKey.check/resolve`, and `ModelRuntime.isUsingSubscription(providerId)`. Candidate `check` returns OAuth subscription metadata from side-effect-free `status`; candidate `resolve` delegates to the fixture central authority. Preserve the built-in Codex provider's models, dedicated stream functions and subscription metadata; native credential storage stays empty. A retained OAuth metadata descriptor must not become a second login/refresh authority.

- [ ] **Step 1: Write failing acceptance tests.** Add `Pi checks central auth for the next model call within one turn`, `Pi metadata remains subscription auth without a copied grant`, and `Pi blocks a changed generation and failed renewal before transport`. Assert two request checks, one central renewal, zero native refreshes, correct same-account headers/model/high reasoning, `subscription === true`, no forced Off, no new transport call after refusal, `restartCalls === 0`, and unchanged native session. Also exercise direct native request entry, not only the extension's user-input event.
- [ ] **Step 2: Run RED.** `PSHERMES_CODEX_CONTRACT=1 node --test --test-name-pattern='Pi' packages/pshermes-hermes-adapter/test/codex-native-contract.test.js`. Expect the missing `renewal` behavior/empty-store metadata assertions to fail. Existing two-call `completeSimple` coverage alone is not a one-turn proof.
- [ ] **Step 3: Implement only the disposable native Provider Adapter.** Use the installed typed methods above, retain direct native transport, and force native login/refresh/storage writes to fail in the fixture. Run a real isolated native tool-loop operation whose first intercepted model response asks for a harmless fixture tool and whose next model response completes. Keep the native loop; do not simulate it by independently invoking two user submits. Verify extension registration is effective before initial model selection and coexists with the existing change-observer extension. If subscription status needs a fabricated stored OAuth credential, record failure instead of shipping that mechanism.
- [ ] **Step 4: Run GREEN.** Repeat the command; require all selected Pi cases to pass with zero skips and no owner I/O/network. Record exact native loader/extension signatures, SSE/WebSocket coverage and unsupported surfaces. A transport not exercised remains unverified, not implicitly covered.
- [ ] **Step 5: Commit.** `test: prove Pi request-time central OAuth renewal`.

### Task 2: Prove dsh refresh at its native LLM waterfall and metadata-only snapshot reads

**Files:** Modify the three JS files above and the verification report.

**Interfaces:** Installed `@deepseek-ai/dsh-llm` declares `ctx.on('llm/stream', async function* (options, next) {...})`; `next()` reaches the already-selected native adapter. The frozen request is read-only. For managed `openai-codex` only, resolve central auth and publish an access-only in-memory snapshot before `yield* next()`. The managed credential-reference Adapter answers from that snapshot; unrelated refs/records delegate unchanged. Keep native `llm-pi-ai.apply`, its built-in Codex provider and no explicit unsupported `api` override. No second LLM Adapter or Agent Loop.

- [ ] **Step 1: Write failing acceptance tests.** Add `dsh waterfall renews before each native tool-loop model request`, `dsh catalog reads a snapshot without central resolution`, `two dsh requests share one central refresh`, and `dsh refusal stops before native dispatch without mutating frozen request`. Assert metadata central resolve/refresh/transport counts are zero, request checks occur per call, renewal count is one across concurrent consumers, no native refresh/store writes, request bytes/controls are unchanged, other providers are unaffected, and replaced generations/failed refresh cannot reach transport. An absent snapshot must not expose a bogus working credential; an expired snapshot may establish catalog presence only, never authorize a stream without request-time resolution.
- [ ] **Step 2: Run RED.** `PSHERMES_CODEX_CONTRACT=1 node --test --test-name-pattern='dsh|catalog' packages/pshermes-hermes-adapter/test/codex-native-contract.test.js`. Expect the missing waterfall/snapshot integration to fail, not an owner environment or schema error.
- [ ] **Step 3: Implement only the disposable Cordis composition.** Use the real installed `LlmRuntime` waterfall and native `PiAiAdapter`, not a hand-called lookalike middleware. Each request gets central validation before native resolution; catalog reads only the committed snapshot. Publish snapshots monotonically so a delayed call cannot replace newer auth with an older generation. Exercise a native tool-loop continuation and `prepareCall(...).stream(...)` as well as direct `llm.stream`. Do not edit native packages or resolve native records to obtain refresh ownership. Verify retries or replay middleware cannot bypass or duplicate the central request check unexpectedly.
- [ ] **Step 4: Run GREEN.** Repeat the command; all selected dsh cases must pass with zero skips. Record exact service composition/isolation and waterfall ordering. If a background native call bypasses the waterfall, identify that call and leave the gate blocked; do not claim the hook covers it.
- [ ] **Step 5: Commit.** `test: prove dsh central renewal through native request waterfall`.

### Task 3: Prove Hermes request-time auth/account headers through its native provider extension

**Files:** Modify `codex-hermes-client.py`, its JS runner/tests, and the verification report. Temporary plugin files live only inside the probe's disposable `HERMES_HOME`.

**Interfaces:** Installed `ProviderProfile.build_client_kwargs_extras(**context) -> dict` is applied by native `create_openai_client` before its ordinary OpenAI SDK construction. Candidate: a managed-only profile supplies an HTTPX client with `event_hooks={'request':[on_request]}`. The hook runs after SDK request construction and before direct HTTP dispatch, resolves central access auth, replaces Authorization and derives account headers from that same token. A sync HTTPX Client uses a sync hook; any exercised AsyncClient needs an async hook, as required by [HTTPX's event-hook contract](https://www.python-httpx.org/advanced/event-hooks/). Keep the normal native builder, fixed Codex endpoint and `codex_responses`; do not replace `responses.create`, implement another client protocol, or enable app-server. Private helper invocation remains a trusted absolute command/argv decision to freeze from this probe, never user-supplied input.

- [ ] **Step 1: Write failing acceptance tests.** Add `Hermes native request hook renews bearer and account headers together`, `Hermes cached key cannot bypass central generation refusal`, and `Hermes metadata and unrelated providers never invoke central resolution`. Use the real native builder/OpenAI SDK, string control and two same-account epochs; assert correct URL/model/high reasoning, matching headers for every captured request, two request checks, one renewal, zero native refreshes/extra prompt submissions/restarts, no transport after central refusal, and no credentials sent on foreign-host/redirect requests.
- [ ] **Step 2: Run RED.** `PSHERMES_CODEX_CONTRACT=1 node --test --test-name-pattern='Hermes' packages/pshermes-hermes-adapter/test/codex-native-contract.test.js`. The existing callable-only probe already demonstrates missing account headers; the new selected-path assertions must fail until the native extension is exercised.
- [ ] **Step 3: Implement only the temporary native provider extension.** Load it by the supported temporary-home plugin mechanism and use normal provider resolution; merely instantiating a profile and manually calling its hook is insufficient. Intercept the final HTTP using `httpx.MockTransport`. Use Python `-I -B`, disable lazy installs, deny owner reads/writes, provider network and app-server children. Preserve native timeout, retry, compression, required identity headers and client close behavior. The request hook must run for primary and auxiliary model calls, and sync/async client paths actually used by the selected Harness. If native construction catches an extension error and falls back, ensure fallback cannot carry a usable managed credential to transport. Deny unexpected endpoints before resolving auth.
- [ ] **Step 4: Run GREEN and freeze Gate 1 status.** Repeat the command, then the entire explicitly enabled native-contract suite. Every required request path must have executed with zero skips. Retain fixed-version source references and distinguish primary SDK builder tests from full native long-turn evidence. Refreshable command-token caching alone is no longer the selected acceptance mechanism. No complete-loop claim is allowed from two isolated SDK calls.
- [ ] **Step 5: Commit.** `test: prove Hermes request-time central access auth`.

## Final gate and handoff

Run the enabled suite with explicit `PSHERMES_DSH_ENTRY`, `PSHERMES_PI_CLI`, `PSHERMES_HERMES_PYTHON` (the full dependency venv), and `PSHERMES_HERMES_SOURCE`. Run `node --test packages/*/test/*.test.js` with the opt-in also enabled, `git diff --check`, changed-path active diagnostics, and package dry-run; report every failure/skip. The previous green baseline with contract cases skipped is not gate evidence.

All three mechanisms above are **candidates justified by installed public source**, not working contracts. If any fails, report the exact uncovered request path and smallest missing hook rather than introducing an unapproved fork, copying grants or weakening the per-request requirement. Do not promote the prior reference/record/callable failures into proof that all central-token integration is impossible.

Passing native probes still does not settle acceptable provider/client-registration use or general managed-Host absence. Preserve both explicit gates in the original plan; do not silently implement a new lifetime marker. Once Gate 1's full requirements are established, execute original Tasks 2–4 (store, auth core, stopped CLI), then freeze the second-stage production integration plan against the now-proven native signatures. Actual login/deployment remains separately authorized.

## Self-review

- Coverage: confirmed request-time renewal is in all three tasks; metadata reads, same-account epochs, shared refresh, grant replacement and failure-before-dispatch have explicit tests. Store/core/CLI/UI/registry work is intentionally owned by the linked original plan, not omitted from overall delivery.
- Interface consistency: fixture calls use the planned `status`/`resolve` vocabulary and `apiKey/expiresAt/generation` result. Native-specific plugin/HTTP signatures are from installed public source; executing them is the point of this gated plan.
- Scope: no product code, dependency additions, native package patches or owner operations are authorized by this document. Native inline execution is preserved, but obtain review of this updated plan before starting it.
