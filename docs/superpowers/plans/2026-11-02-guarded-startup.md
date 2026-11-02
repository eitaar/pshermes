# Guarded Startup Implementation Plan

**Goal:** Connect the tested ownership boundary to the actual startup launcher and adapter initialization, without activating the owner's installation.

**Spec:** `docs/research/2026-11-02-auth-optimization.md`, Host lifecycle section; `docs/verification/2026-11-02-host-ownership.md`.

## Design decisions

- Existing uncommissioned installations are not silently migrated. `--guarded` requires commissioned ownership; once the fixed ownership directory exists, ordinary startup also requires the guard. Check-only remains read-only and does not claim readiness.
- Reserve startup before reading/preparing/publishing native configuration. Fence launcher ownership before publication and launch. A stopped-operation wrapper reserves repair through the whole callback.
- Launch Node with an ESM preload before the native dsh entry. The actual child claims ownership, then waits for parent IPC approval after the parent verifies the claimed OS process. Failed/missing acknowledgement must never execute the native entry or report startup success.
- Remove the private bootstrap nonce from the child's environment before native entry; never pass it in command arguments or logs. Adapter initialization independently requires the same process-local claimed ownership for a guarded registry, rejecting direct/native bypass before mount/storage effects.
- Release pre-launch failures only when the guard still belongs to the launcher. After any launch attempt, conservatively retain ownership: native consumer enrollment/cleanup is not yet composed, so even exit code zero does not prove every child is stopped. No invented shutdown proof or automatic lock recovery.
- This establishes startup ownership, not native application/UI readiness or per-request admission. OAuth remains unconnected. No real login, deployment, native edits or owner process changes.

## Work and tests

- [x] Extend ownership with `assertLauncher(nonce)` and `assertClaimed(nonce,pid)`; preserve all existing lifecycle behavior.
- [x] Add `host-lifecycle.js` for guarded-directory detection, in-process Host attachment/assertion and `withStoppedOwnership(directory, callback)`; check unknown/missing state conservatively.
- [x] Wire `runStartup`, default launcher and private preload. Add `--guarded` without changing legacy startup/check behavior. Extend `index.js` before any adapter side effects.
- [x] Regression-first tests: reservation before preparation; no preparation/publication on competing repair; read-only check; direct adapter refusal; pre-launch cleanup; retained uncertain launch; actual spawned-child handshake before entry; wrong/missing bootstrap refuses; nonce not inherited; repair refuses while Host exists.
- [x] Run focused and full regression with isolated pinned native roots; report exact limits and save a local commit.
