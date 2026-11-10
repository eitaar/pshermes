# Confirmed Windows Tree Stop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Remove redundant process-helper launches while preserving verified guarded shutdown.

**Architecture:** Extend the existing single-target helper with an optional adopted descendant. One Windows helper retains exact handles, terminates in parent-first order and confirms exit. Backend skips polling only for the native identity covered by that completed batch.

**Tech Stack:** Node.js, Windows PowerShell/.NET process APIs, node:test; no new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-09-confirmed-windows-tree-stop-design.md`

## Global Constraints

- Native dsh disposal remains five seconds; no native source patch or controller-only pre-drain.
- Preserve PID/start/boot checks, fail-closed errors, launcher acknowledgment and fresh ownership confirmation.
- Never clear or restart a failed fenced preview, or replay an uncertain request.
- Existing dirty PR work and historical evidence remain intact. Commit/push with the completed PR reconciliation, not before validation.

## Review Focus

- Native identity assigned after a memoized stop starts: fallback verification remains.
- Parent absent while adopted descendant lives: still terminate and verify the descendant.
- Invalid/stale second identity: validate inputs before killing anything; never kill a replacement.
- Taskkill zero without target exit: bounded wait must reject.
- Lost helper/failed ownership confirmation: no successful drain claim.

## Task 1: Confirm the launcher/native pair in one Windows helper

Files: `packages/pshermes-hermes-adapter/src/process-identity.js`, `src/backend.js`, `test/process-identity.test.js`, focused backend test if required.

Interface: `terminateSystemProcessTree(identity, descendant?) -> Promise<void>`. Existing single-target calls continue to work; successful matching-target termination now guarantees handle-confirmed exit.

- [ ] Add a real Windows parent/child test proving both supplied targets exit, including an already-exited parent with a still-live adopted descendant. Existing code ignores the second target, so the orphan case must fail before implementation.
- [ ] Add refusal/survival checks for malformed second identity, duplicate/conflicting PID, stale start/boot and inspection failure; require no unsafe target termination.
- [ ] Run `node --test test/process-identity.test.js` from the adapter package and preserve RED.
- [ ] Implement one helper, validating all matching handles before termination, using a shared five-second wait budget and the existing ten-second outer helper limit. Require helper success acknowledgment and exact target exit.
- [ ] Integrate one backend call. Capture which native identity the memoized stop covers; retain fallback polling if the current native identity was not covered.
- [ ] Run focused tests and the unchanged-native instrumented actual-adapter fixture. Verify exit0, drained ownership release, exact prior identities exited, and no outbound fixture attempts.
- [ ] Run default and pinned-native suites, inspect changed-file diagnostics, obtain independent review, then qualify fresh live stop/restart without touching failed profiles.
- [ ] Commit with the completed PR #22 reconciliation only after applicable acceptance gates pass.
