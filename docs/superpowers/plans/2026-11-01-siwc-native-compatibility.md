# SIWC Native Compatibility Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans, Native inline. The owner approved the official SIWC design and dummy verification; real auth, installed modifications and rollout are excluded.

**Goal:** Establish whether installed Pi, dsh and Hermes can emit the documented ChatGPT-plan Responses request without replacing their native loops.

**Architecture:** Reuse the isolated dummy native-contract runner and audit traps. Add a separate SIWC mode, intercepting only final provider HTTP. Characterize unmodified native builders first; qualify native customization only with a separately observed failing acceptance case. Do not implement a production auth store or inference proxy.

**Tech Stack:** Existing Node ESM/node:test, Pi AI 1.4.0's ordinary `openai` Responses provider, dsh rc.3 llm-pi-ai, unchanged Hermes d923a5e Responses transport and OpenAI SDK.

**Spec:** [Approved supported-flow amendment](../specs/2026-10-31-central-codex-auth-design.md#approved-supported-flow-amendment--2026-11-01), [primary sources and contract delta](../../research/2026-11-01-chatgpt-plan-supported-flow.md).

## Global Constraints

- pshermes owns the grant and refresh; native consumers receive access only.
- Use `https://api.openai.com/v1/responses`, `store:false`, `stream:true` and full input context. No backend-api, app-server, proxy, native source edits or real login/inference.
- Checks remain session start/resume and pre-input; no uninterrupted long-loop renewal guarantee.
- Catalog metadata must not refresh. Real entitlement is not inferred from static models or intercepted HTTP.
- Preserve canonical/native identity separation, native history and standalone auth/settings.
- Stop at a concrete unsupported seam; do not silently remove local tools, alter billing or change Harnesses.

## Review Focus

1. A text-only success must not hide unsupported tool declaration/replay.
2. A custom native provider alias must not disable built-in SIWC field filtering.
3. Record native kwargs before the external Provider's transformation and separately capture final wire; HTTP mocks must not rewrite outgoing requests or counterfeit stock compatibility.
4. A shared package version does not prove security of its login/ID-token implementation.
5. Earlier backend-api green results do not establish new public-route compatibility.

## Task 1: Characterize native public Responses wire

**Files:** Create `fixtures/siwc-native-contract.mjs`, `fixtures/siwc-hermes-client.py`, `test/siwc-native-contract.test.js`; add only SIWC dispatch in `fixtures/codex-native-contract.mjs` and `fixtures/codex-hermes-client.py`.

**Interfaces:** Existing `probeCodexContract({harness, mode:'siwc'})` runs the guarded child. New `probeSiwcNode(harness)` consumes installed native modules and returns sanitized `requests:[{url,bearerMatches,body}], nativeRefreshCalls`. Python dispatch reuses the existing audit guard and native Hermes builder/Responses transport. No bearer leaves the child.

- [x] Write three opt-in assertions (Pi/dsh/Hermes): one captured HTTP request, exact endpoint, matching dummy bearer, selected model/High, store false, stream true, input array retaining known prior user/assistant/current user; no documented forbidden fields or explicit system items; function/custom tools only in namespace/additional-tools representation. `assert.deepEqual(violations, [])` fails with field names, not secrets.
- [x] Run `PSHERMES_CODEX_CONTRACT=1 node --test --test-concurrency=1 packages/pshermes-hermes-adapter/test/siwc-native-contract.test.js`; expect RED first on missing fixture, then any native payload incompatibility. Set explicit installed paths as in existing probes.
- [x] Implement guarded direct native request construction with ordinary Responses provider and one local tool declaration. Preserve the original outgoing body. Final HTTP is an offline synthetic failure so this proves construction only, **not completion/tool execution**. Use native stream/build Interfaces, not handcrafted compatible JSON.
- [x] Rerun: acceptance may remain RED; freeze precise differences and mark Task 2 blocked if no verified native customization seam exists. Add passing characterization assertions only under a distinct test name; never turn the acceptance expectation into the observed unsupported shape.
- [x] Audit the installed `openai` SIWC OAuth candidate's callback/identity behavior against official docs without invoking login; record missing validation separately. Commit tests and measurements with accurate pass/fail counts.

**Checkpoint — 2026-11-02:** Construction, native-loop/terminal and mutation-oracle
cases pass 17/17; historical admission/Adapter regressions add five passes. Stock Hermes
remains incompatible and separately characterized. The qualified fixture external
Provider is not installed product code. Task 2's controller/publication work
is qualified only as bounded offline evidence: the actual dsh Controller/Gateway slice passes
5/5 with fixture-only guards and real JSONL cold resume. Independent review of
84c814a found a P1 context oracle gap and P2 disposal gap; one parent-led RED→GREEN
pass corrects both, without independent reapproval. Final selected suites pass
27/27 and the default suite 334/394, 60 skips, zero failures at that checkpoint.
The separate-process publication slice passes 21/21 after parent-led RED→GREEN
correction of the independent review's P1 persisted-rotation oracle gap, without
independent reapproval. Selected totals are 48/48; the default suite is334/415,
81 skips, zero failures with isolated actual Pi1.4 selection. Owner Pi1.5 compatibility and
production durable storage remain unqualified; overall OAuth Gate 1 is not clear.

## Task 2: Qualify native continuation and admission (conditional)

**Files:** Extend the SIWC fixtures/tests only after Task 1 is green or its native customization is proven. A separate native controller/publication supplement is required for any production interfaces.

**Interfaces:** Native provider payload hook, dsh provider registration extension and Hermes supported transport/provider configuration only where verified. Existing actual `SessionController.prompt`, native Agent session/loop, Gateway/RPC remain the integration boundary; fixture authority remains dummy.

- [x] Prove a real native tool continuation using documented additional_tools local function declarations with full subsequent HTTP context; response.failed/incomplete/premature close must not be successful completion. Assert all outgoing model/High and complete prior user/assistant/tool context. Pi/dsh use existing support; Hermes requires the external Provider's body adapter and terminal guard. Partial text may remain; only successful completion is forbidden.
- [x] Drive actual dsh controller create/resume/prompt, not direct Agent.followup alone. Refuse before inbox/session mutations on auth failure, busy concurrency or replaced grant. Preserve native request/access validation. Five controller cases pass, including exact context mutation controls and independent guard disposal before native Controller teardown; see the 2026-11-02 verification checkpoint. Fixture-only proof, not browser/production auth delivery.
- [x] Use two concurrent fixture sessions to prove one central refresh and safely published access-only state; inject write/rename/refresh uncertainty and generation changes. No native refresh tokens/ambient auth fallback. Real helper-process locks/files/native consumers, ACL readback and pre-rename fences pass 21/21. Independent review found one P1 persisted-rotation oracle gap; one parent-led RED→GREEN pass adds exact private access/refresh/expiry tuple comparisons and three actual bad-persistence controls, without independent reapproval. Controlled process-restart evidence only, not product storage, power-loss guarantees or production latency.
- [x] Rerun the completed wire/continuation slice serially: SIWC/admission/Adapter 22/22; full suite 334/389 with 55 skips and zero failures. Independent review of f92c438 found two P1 oracle gaps; one parent-led RED→GREEN pass added independent native kwargs snapshots and all-outgoing failure/retry checks with deliberate corruption rejection. No second independent review. Those counts are the earlier wire-only checkpoint; the subsequently corrected controller slice raises selected totals to 27/27 and full totals to 334/394 with 60 skips. The subsequent bounded publication checkpoint raises selected totals to48/48 and the default suite to334/415,81 skips,zero failures; production storage remains gated.

## Independent gates

Stopped-Host absence remains open: `--stopped`, a Hermes identity endpoint or private operator owner records do not prevent a racing dsh Host start. A new lifetime-exclusion design must be explicitly approved before implementation. SIWC terms/privacy/background consent, registration UX, account eligibility and live provider acceptance remain separate. No production auth implementation until these gates and its concrete implementation plan are satisfied.

The [remaining-gate assessment](../../research/2026-11-02-siwc-release-gates.md)
rechecks official saved-registration/account controls, the unchanged inspected
Pi1.4/1.5 OAuth module, connected-app/privacy/background-use conditions and the
unverified Host lifetime boundary. The completed dummy checkboxes do not satisfy
those product gates. No new account UX, lifecycle architecture, real sign-in or
owner-version change is approved by this plan's completion.

## Self-review

Task 1 is deliberately construction-only and may discover a blocking native tool/body gap. Task 2 cannot consume it as accepted until that gap is resolved. Native code is untouched; source inspection of existing SDK support does not equal secure OAuth delivery. User already authorized this offline scope and execution method; do not ask again merely to start the characterization.
