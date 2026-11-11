# Host Ownership Foundation Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans task-by-task. The owner delegated implementation choices and requested continuation; no new design interview is required.

**Goal:** Implement and test persistent installation ownership before connecting real OAuth to native runtimes.

**Architecture:** Reuse the core's protected transactional file writer for a separate control record. Bind startup/repair ownership to boot and process-start identity, transfer readiness to the actual Host, and register consumers before use. This deliverable is the private lifecycle boundary, not an activated Host plugin or per-request reservation system.

**Tech Stack:** Existing Node ESM and node:test, Windows OS process metadata/Linux procfs; no dependencies.

**Spec:** `docs/research/2026-11-02-auth-optimization.md`, Host lifetime section and delivery step 2. The original confirmed per-native-request renewal requirement remains in force; the audit's narrower renewal proposal does not supersede it.

## Constraints and decisions

- No owner process/configuration changes, native edits, real sign-in or deployment.
- Fixed `.pshermes-ownership` under a canonical installation directory. Links/conflicting roots refuse. Never let callers pick unrelated lock roots for the same installation.
- New state is uncommissioned. An explicit trusted absence verifier must succeed under exclusion; no default verifier, port-only or `--stopped` shortcut. Actual legacy inventory/activation remains gated.
- Startup and stopped repair use the same persistent reservation. Actual Host claims its nonce before readiness; consumers claim separately reserved tickets before receiving credentials.
- Launcher death never releases ownership. After handoff, actual Host liveness governs consumer validity; failed/missing/ambiguous process identity refuses.
- Only the reserving launcher may release startup ownership, after confirmed Host/consumer exit. Pending consumer launches prevent release. Repair cannot launch consumers.
- No lock stealing, PID-only recovery, TTL expiry or automatic reboot recovery. Changed boot refuses. This foundation cannot recall already dispatched requests or close check-to-send races; request reservations/holds are a later integration requirement.

## Review focus

Unknown liveness must not equal death; pending child launch must block cleanup; a live orphan must remain blocked after Host death; malformed/missing control must not recreate permission; an unclaimed Host with a stale nonce must not become ready after release.

## Task 1 — Protected lifecycle and OS identities

Files: `src/central-auth-store.js` (extract its existing private generic transaction engine; preserve openAuthStore API), `src/host-ownership.js`, `src/process-identity.js`, `test/host-ownership.test.js`, `.gitignore`.

Interfaces: `openHostOwnership({directory}, {inspectProcess?, processId?})` (second argument is the private test seam) returns `commission(verifyAbsent)`, `reserve(mode)`, `claimHost(nonce)`, `reserveConsumer(nonce)`, `claimConsumer(nonce,ticket)`, `assertHost(nonce)`, `assertConsumer(nonce,ticket)`, `release(nonce)`. Modes are `startup` and `repair`. Nonces/tickets are private bootstrap capabilities, never public browser authorization.

- [x] Add a failing lifecycle test: uncommissioned refusal, negative verifier, positive verifier, startup/repair exclusion, explicit clean release.
- [x] Implement only that lifecycle using shared protected storage, then run the test.
- [x] Add failing Host handoff and consumer tests; implement readiness/liveness and cleanup rules.
- [x] Add fault controls for PID reuse, unknown/dead owners, boot changes, pending launch, stale nonce, control corruption/deletion and failed commit; make them pass without auto-recovery.
- [x] Exercise real separate child processes and actual OS creation identities; kill only fixture children, prove Host-death/orphan refusal and explicit cleanup by the living launcher.

## Task 2 — Verify and record limits

- [x] Run ownership and existing central-core suites serially.
- [x] Run default package regression with isolated pinned native configuration, Node syntax checks and changed-path diagnostics.
- [x] Document evidence and distinguish this private tested boundary from startup/plugin/CLI wiring, actual legacy cutover, request reservations, native authentication and rollout. Save a local commit only.
