# Prior-boot Idle Owner Retirement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Safely retire an explicitly selected, proved prior-Windows-boot startup owner with no pending managed requests, then require same-registration returning authorization.

**Architecture:** Reuse protected ownership transactions, strict boot proof, authentication inspection and the existing recovery ledger. Add a distinct audit outcome and public CLI operation; do not infer unknown inference settlement or add an automatic startup repair.

**Tech Stack:** Existing Node ESM, native `node:test`, Windows process/ACL boundary; no new dependencies.

**Spec:** [ADR-0139](../../adr/0139-explicit-prior-boot-retirement-with-no-pending-requests.md), explicitly approved by the operator. Parent implements inline; independent review is already required before live execution.

## Global Constraints

- Require Windows, a commissioned/bound startup owner, claimed Host and zero pending requests.
- Require the exact previous boot and saved registration plus explicit acknowledgment.
- Preserve authentication bytes, history files, all previous audits and the exact former owner.
- Keep same-boot and unsupported/uncertain conditions fail-closed.
- Require same-registration returning login; no request replay, cookie copying, old-token refresh or reused-PID termination.

## Review Focus

- Empty-ledger audit must not accept a hidden reserved/dispatched/uncertain request.
- Wrong registration/generation, auth boot, pending registration and uncertain refresh/logout must not retire ownership.
- PID reuse or null reservations must not bypass numeric Windows boot/start proof.
- New audits must reread through the production validator and retain the existing returning-login fence.
- A lost response after durable commit must not trigger a second retirement; execution baseline must already exist.

---

### Task 1: Implement explicit retirement and prove its boundaries

**Files:**
- Modify `packages/pshermes-hermes-adapter/src/host-ownership.js` and `src/request-recovery.js`.
- Update `src/startup.js` recovery refusal copy only if needed.
- Test `test/request-recovery.test.js` and `test/host-ownership-batching.test.js` using their existing protected-store fixtures.
- Update `docs/central-authentication.md` and `docs/verification/2026-11-08-siwc-followthrough.md`.

**Interfaces:**
- Add `guard.retireIdleOwner({ previousBootId, registrationId, acknowledgePriorBootRetirement: true })`.
- CLI: `recover retire-owner --config-dir <absolute-dir> --previous-boot <ticks> --registration <saved-id> --acknowledge-prior-boot-retirement`.
- Return `{ auditId, requestIds: [], outcome: 'no-pending-requests', reauthorizationRequired: true, registrationId }`.
- Append the existing audit shape with `outcome: 'no-pending-requests'` and `acknowledgment: 'prior-boot-owner-retirement'`; do not rewrite old entries.

- [ ] Add a public CLI test: empty prior-boot owner retires, exact prior audit/owner/auth/history survive, repeated retirement refuses, startup stays barred and ordinary verified returning login lifts the hold.
- [ ] Run that test against the current implementation and retain the expected unsupported-operation RED.
- [ ] Add bounded negative cases for CLI omissions/duplicates/force; every pending-request phase; same/future/mixed boots; unbound owner; wrong registration/generation; uncertain auth. Assert ownership/auth byte identity on refusal.
- [ ] Implement the minimal parser branch, core method and strict new audit variant. Reuse existing returning-auth logic rather than introducing another clear-required flag.
- [ ] Run both recovery files serially, then the adapter suite under a fresh disposable environment. Preserve the reboot-interrupted prior run without claiming its partial TAP output is a clean aggregate.
- [ ] Obtain independent source/wrapper review and record exact source hashes.
- [ ] Execute one explicitly approved retirement with durable pre-mutation evidence and correlated readback; separately reauthorize the same registration in the normal browser.
- [ ] Stage only reviewed source changes, start the guarded preview once, and require real readiness/exporter mounting before new live sends.
- [ ] Update verification records with actual outcomes. Commit only the intended product/docs/test changes after acceptance; never add the private `.superpowers` evidence tree wholesale.
