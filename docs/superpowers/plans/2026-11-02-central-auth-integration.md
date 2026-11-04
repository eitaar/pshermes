# Central Authentication Integration Implementation Plan

> Execute inline with executing-plans and test-driven-development. Continue across task boundaries; do not end delivery at an intermediate component. One independent final review, then regression-first correction of blocking findings.

**Goal:** Finish the remaining offline product integration of central SIWC authentication and lifecycle ownership across managed Pi, dsh and Hermes, plus guarded local account operations.

**Spec:** `docs/research/2026-11-02-auth-optimization.md`, approved amendments in `docs/superpowers/specs/2026-10-31-central-codex-auth-design.md`, and existing native/controller/publication verification. Confirmed per-native-model-request renewal overrides the audit's narrower pre-input-only proposal.

**Architecture:** Existing central authority and protected control record; native runtimes retain inference/history/tools. Only access credentials reach native provider interfaces. No inference proxy, persistent auth daemon or native-source patches. Fixed own-app SIWC identity and public Responses wire contract remain required.

## Global constraints and scope

- Existing River/API-key behavior, standalone Pi and owner installations remain unchanged.
- Real authentication, live cutover/deployment, push/merge and acceptance of provider terms are not authorized.
- Implement and exercise actual product seams with dummy credentials, real isolated native processes/controllers and synthetic provider transport.
- Account mutation is initially a stopped-only CLI operation under the same lifetime guard; do not invent an unauthenticated HTTP auth API or silently activate background inference. Browser account UI is not required to use this local CLI.
- Do not erase uncertainty, weaken history/identity checks, silently retry an old refresh token or use another billing route.
- No completion claim while native connection, consumer cleanup, request-time renewal or a blocking independent-review finding remains unresolved. Track externally excluded live-provider/rollout checks separately, not as completed tests.

## Review focus

Actual Hermes process identity behind its launcher; native constructor fallback leaking history; pending child launches on spawn failure; teardown racing new input; tool-loop refresh rather than only user-input refresh; account changes with stale recipient snapshots; missing ownership/control; auxiliary routes; original plus cleanup errors; private token/URL leakage.

## Task 1: Native consumer lifecycle and verified shutdown

Files: `src/host-ownership.js`, `src/host-lifecycle.js`, `src/startup.js`, `src/backend.js`, `src/shared-backend.js`, `src/pi-rpc.js`, `src/index.js`, associated lifecycle/native tests.

- [x] Add failing ownership tests for Host adoption of a launched consumer's OS identity, shutdown sealing, and release only after sealed Host plus all registered consumers exit.
- [x] Implement the minimum guarded lifecycle operations; unclaimed or uncertain launch tickets remain blocking.
- [x] Register Pi children and the authenticated actual Hermes process, not merely its executable launcher. Reject unowned existing backends in guarded mode.
- [x] Wire asynchronous shutdown: deny new managed starts, stop/await owned children, retain failed/unknown cleanup and permit launcher release only on verified normal shutdown.
- [x] Run lifecycle/native regressions, including actual isolated process exit and orphan controls.

Checkpoint: 395/476 full-regression passes, 81 skips, zero failures. See
`docs/verification/2026-11-02-native-consumer-lifecycle.md`. Hermes retirement is
synthetic in this checkpoint; full installed Gateway/worker and request ownership
qualification remains part of Task 2. No whole-integration completion is implied.

## Task 2: Request-time central integration in all three runtimes

Files: existing model registry/projection/startup interfaces, central auth and control modules, managed Pi extension, dsh credential/admission seam, external Hermes provider, and existing SIWC native/controller fixtures/tests.

- [x] Reconcile concrete SIWC configuration with strict registry validation and per-recipient projection, without dummy refresh grants or API-key fallback.
- [x] Add actual product admission/request tests before implementation: source generation/registration, exact access-only tuple, renewal during a tool loop, failure before input/history mutation and unknown-outcome refusal.
- [x] Implement central resolution and durable request/hold fencing at native request boundaries. Native credential interfaces receive access-only data; refresh remains in the central component.
- [x] Use existing supported native seams; disable unqualified background/auxiliary routes before client construction. Prove zero HTTP requests on auth/setup failure, including ambient-key/fallback cases.
- [x] Verify exact endpoint/model/effort/context, completion/tool continuation, concurrent renewal, reattachment and cold resume across actual dsh Controller, Pi RPC and Hermes Gateway. Qualify intended Pi versions explicitly rather than weakening version checks.

Final Task 2–4 evidence: `docs/verification/2026-11-04-central-auth-integration.md`.
The complete pinned npm suite passes 497/507 with zero failures and 10 existing
opt-in browser skips. Independent product-source re-review is PASS. Historical
interrupted assertions are not retroactively diagnosed; current acceptance is
based on the complete run, not combined partial logs. No rollout is authorized.

### Earlier partial Pi RPC checkpoint

The opt-in `startPi` authentication seam now passes an actual isolated Pi 1.4 RPC
turn with its native `write` tool: the next request renews through the central
provider exactly once, persists the exact rotating tuple, retains model/High and
prior wire context, and permits verified ownership release. Evidence:
`.superpowers/sdd/2026-11-02-central-auth-integration/pi-product-isolated-red.log`
and `pi-product-green.log`. Both Host and Pi report zero socket attempts.
This is one happy-path test, not registry/index wiring, a negative-path matrix,
three-Harness integration or independent approval.

Isolation incident: the first attempt (`pi-product-red.log`) used only a preload
fetch replacement. Pi's dispatcher overwrote it, and a real OpenAI request with
the deliberately fake API key and fixture input returned HTTP 401. The outgoing
body was not captured. No real credential was supplied. That attempt is **not**
offline contract evidence. The fixture now denies socket/TLS/UDP/DNS activity and
protects its fetch replacement; the actual-dispatcher/loopback-refusal self-check
passes in `pi-isolation-green.log`, before the subsequent isolated RED/GREEN run.
Installed native sources and owner configuration were not changed.

## Task 3: Guarded local account operations

Files: startup/auth CLI dispatch, existing central auth interfaces and account documentation/tests.

- [x] Implement stopped-only status/login/returning selection/logout with redacted account display, explicit privacy/consent messaging and trusted browser-opening callback. No bearer export or token-bearing URL logging.
- [x] Prove Host/consumer exclusion, cancellation, retained registrations, provider refusal, generation change and uncertain remote revocation using dummy auth.
- [x] Reconcile usage/status documentation with the implemented complete path; describe supported recovery and excluded live-provider verification precisely.

## Task 4: End-to-end verification and independent review

- [x] Run all relevant enabled offline native contracts plus the default full suite; no unresolved failures or silently omitted Harness.
- [x] Package/syntax/active diagnostics and credential-exclusion checks.
- [x] Supply a whole-change review package and spec/plan/ledger to one fresh independent reviewer on an explicit available model.
- [x] Reproduce and fix blocking findings in one parent-led RED→GREEN pass, rerun the full suite and preserve exact evidence.
- [x] Commit locally, report completed capabilities, exhaustive rulings/deferred minors and genuinely excluded operational checks. No push or live activation.
