# Codex Adapter Admission Contract Plan

> **For agentic workers:** Use superpowers:executing-plans, Native inline. The owner said `go` for offline Adapter/Gateway verification; do not ask for execution selection again.

**Goal:** Exercise pshermes' actual Hermes and Pi runtime Adapters over native Gateway/RPC with dummy access snapshots, without changing native sources.

**Architecture:** Keep all admission orchestration fixture-only until durable auth and product integration gates pass. A fixture credential authority checks session creation/resumption and each input, publishes access-only material, and refuses failed renewal/replaced grants before native submission. Existing Adapters, native dispatchers, histories and inference clients stay real; intercept only external HTTP and non-auth platform probes.

**Tech Stack:** Existing Node ESM/node:test, installed Hermes d923a5e with full-dependency Python, Pi 1.4.0, existing dsh SessionStore as available, native loopback Gateway and Pi RPC.

**Spec:** [Current owner amendment](../specs/2026-10-31-central-codex-auth-design.md#current-owner-amendment--2026-11-01). Previous mechanism checkpoint: `506b244`.

**Executed follow-up:** Actual Hermes/Pi Adapter cases pass 2/2 (zero skip); unchanged-native mechanism cases pass 3/3; default installed-native-enabled suite passes 334/372 with zero fail and 38 opt-in/browser skips. The original count-5/messages-4 failure is preserved as red evidence. pshermes now verifies a mismatched display count against the existing authenticated, read-only native HTTP export, without changing `historyFingerprint` or native code. The raw fallback refuses ancestry, incomplete/invalid snapshots and HTTP/size failures; normal legacy hashes are unchanged. See the [raw-export follow-up](../../verification/2026-10-31-codex-native-contract.md#native-raw-export-follow-up--2026-11-01). Independent review found one P1 transport-assertion gap, fixed in one parent-led RED→GREEN pass: all outgoing model/effort values and the full prior user/numbered-assistant exchange are now asserted on warm renewal and reconnect. Five mutation checks reject wrong route/effort or missing context. Fresh Adapter 2/2, mechanism 3/3 and combined suite 334/372 (38 skips) pass after that fix; no second independent review was run. This is not production OAuth acceptance.

## Global Constraints

- No installed-source edits, real authentication/refresh/inference, owner configuration, running WebUI, new inference proxy or automatic prompt replay.
- Only pshermes refreshes; fixtures use one fake account and give native consumers no refresh token.
- Checks at session start/resume and before input, not every internal model request. Long-task expiry remains outside the guarantee.
- Authenticated loopback test sockets only. Child environments inherit platform/executable paths, not owner secrets; filesystem/network audit guards remain enabled.
- Source modification in a disposable Hermes copy is not an alternative if this path fails.
- This plan verifies transport feasibility, not production admission or durable secret publication. Provider/client-registration and stopped-owner gates remain separate.

## Review Focus

1. Same-model client rebuild must preserve exact native provider, reasoning and history, not just the bearer.
2. Reconnection must invoke actual native resume and verify the stored session identity; simulated counters are not evidence.
3. Failed refresh/grant replacement must cause zero native prompt submissions and no history or pending-state mutation.
4. Native metadata, auxiliary calls, reconnect/disposal and side effects must not escape isolation or start native refresh.
5. Fixture wrappers must be identified as such; successful wrapped dispatch must not be advertised as installed production auth support.

## Task 1: Verify Hermes Adapter and real Gateway

**Files:** Add `fixtures/codex-adapter-contract.mjs`, `fixtures/codex-hermes-gateway.py`, `test/codex-adapter-contract.test.js`; dispatch a fixture-only gateway mode from `fixtures/codex-hermes-client.py` to reuse its audit guard.

**Interfaces:** `probeCodexAdapter(harness) -> sanitized measurements`; existing `createRuntime(ctx, config, deps, emit)` and `connectGateway({host,port,token})`; native `tui_gateway.ws.handle_ws`, `session.create/resume/history`, `config.set/get`, `prompt.submit` and read-only `GET /api/sessions/{stored_id}/export`. The latter is needed because the native display projection hides model-switch markers; `GatewayClient.readCanonicalHistory` checks raw row identity/completeness and runtime rechecks projection stability. Only pshermes client/runtime code changes; no auth coordinator or Hermes patch is introduced.

- [x] Write opt-in failing assertions for real adapter create, same-session renewal through `config.set model`, actual socket reconnect/resume, matching native transport bearer/account, unchanged route/effort/history, and pre-dispatch refusals.
- [x] Run `PSHERMES_CODEX_CONTRACT=1 node --test --test-concurrency=1 --test-name-pattern=Hermes packages/pshermes-hermes-adapter/test/codex-adapter-contract.test.js`; confirm RED.
- [x] Launch an isolated authenticated loopback app around the installed native Gateway handler. Use real native session/agent construction and intercepted external transport, not fake RPC responses. Reuse production runtime/client with fixture-only admission wrapping of requests; record its explicit limits.
- [x] Run the same command GREEN, record any concrete failed seam without patching native code, and commit evidence.

## Task 2: Verify Pi Adapter and real RPC

**Files:** Extend the new runner/test; add fixture-only Pi Provider extension if needed.

**Interfaces:** Existing `createPiRuntime`, `startPi`/`connectPi`; managed private extension reads an access-only snapshot. No new native RPC auth method or native auth store.

- [x] Add failing Pi assertions for real child RPC/Adapter submission, snapshot renewal without restarting a warm child, actual persisted-session reconnect, unchanged provider/model/high effort, and pre-dispatch failure.
- [x] Run the Pi test RED before implementing its runner.
- [x] Launch a scrubbed fixture child using installed native Pi and the real production Adapter/RPC. Use native provider/model transport with only final HTTP intercepted. Snapshot publication/guard lives in the fixture; protect owner files and report subscription/native-refresh behavior.
- [x] Run GREEN and the default package suite, preserve the evidence and commit.

## Task 3: Reconcile results

- [x] Run new native Adapter cases serially, the existing unchanged-native admission cases, and the default full suite. Keep old patched-Hermes request-time cases historical, not a current prerequisite.
- [x] Check installed Hermes source remains clean, fixture children are gone, package dry-run excludes private artifacts, and changed-path diagnostics/diff checks.
- [x] Update the report with exact evidence and remaining production gates. dsh's prior real AgentLoop mechanism is retained; its complete composer/session-controller path is not newly claimed by this Hermes/Pi transport supplement.

## Self-review

All five Review Focus items belong to the transport assertions or explicit report limits above. Ruling: use existing native raw HTTP export only for mismatched display counts, retaining strict fingerprint checks — avoids trusting a partial display transcript or adopting native modifications — older endpoints, lineage or unverifiable snapshots fail closed. Native close/resume was rejected because close can end child work. No product auth/store/CLI or native patch adoption is planned. Existing user approval permits this offline verification; real login/rollout remains excluded.
