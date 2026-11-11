# Host ownership foundation — offline verification

Date: 2026-11-02. Builds on central core `17a20b3` in the isolated
`test/codex-native-contracts` worktree. This is a **private lifecycle boundary**,
not activated protection for the current Host.

## Delivered

- `src/host-ownership.js`: one durable ownership record at the fixed canonical
  installation directory's `.pshermes-ownership/state.json`. Startup and stopped
  repair contend on that same record, independently of OAuth refresh locks.
- `src/process-identity.js`: OS boot plus process creation identity and PID.
  Windows uses process StartTime and OS LastBootUpTime; Linux uses procfs.
  Confirmed process exit is distinct from failed/inaccessible inspection.
- Existing owner-only ACL/mode checks, staged/fsynced replacement and lock fencing
  are reused through a private extraction in `central-auth-store.js`, retaining
  the existing auth API and state format. No dependency was added.
- New installations start uncommissioned. `commission(verifyAbsent)` requires an
  explicit successful trusted verifier under exclusion. There is no default
  verifier, public CLI flag or assumption that a free port proves absence.
- A launcher reserves `startup`; the actual Host claims its nonce before
  readiness. A consumer launch gets a durable pending ticket before the consumer
  claims it. Missing/pending/wrong tickets cannot establish readiness.
- After handoff, Host liveness governs consumers; launcher death does not erase
  ownership or disable a still-live qualified Host. Host death refuses consumer
  readiness even when its saved nonce and process are otherwise valid.
- Only the original launcher can release startup ownership, after the OS confirms
  all recorded Host/consumer incarnations have exited. Pending launches, live
  orphans and unknown identity block release. PID reuse never counts as continued
  ownership by the former process. No TTL stealing or automatic crash recovery.
- Corrupted, missing, aliased, wrong-installation, impossible or changed-boot
  state refuses. Reboot recovery and stale pending-ticket repair are deliberately
  not implemented as automatic erasure.

## Evidence

Fresh whole default regression: **376 passed / 457 total, 81 skipped, zero
failures**, including all **8 new ownership tests** and the **34 existing auth
core/provider tests**. Serial run used a disposable Pi1.4 managed root and
explicit installed dsh/Hermes paths. The owner's Pi1.5 marker remained untouched.
Log: `.superpowers/sdd/2026-11-02-host-ownership/regression.log`.

The real-process probe forks synthetic Node actors using the default OS identity
inspector, not mock PID checks. It races startup against repair, hands ownership
to the Host, registers a consumer, kills only its fixture Host, verifies the
surviving consumer refuses, and permits explicit release only after consumer
exit. A second handoff kills the fixture launcher: its live Host remains valid,
and subsequent Host exit does not silently free the crashed launcher's record.

Controlled identity/storage faults cover PID reuse, unknown liveness, missing
boot identity, late Host claim, pending launch, changed boot, file replacement,
wrong root, corrupt/deleted state and failed final rename. Two defects were
reproduced before fixing:

1. Read-only protected transactions accepted replacement of their authoritative
   file during process inspection. The shared store now rechecks exact current
   file bytes before returning any successful result, in addition to lock nonce
   fencing. This protects core auth reads as well as ownership checks.
2. Reopening impossible state (owned but uncommissioned, or consumers without a
   Host) did not reject. Schema invariants now refuse both.

Active diagnostics covered five changed JS files: no errors; one pre-existing
spellcheck false positive for the Windows `/fo` flag and one advisory about
correctly parenthesized awaited property access. Node syntax and package dry-run
checks supplement the tests. This step received parent review, not an independent
review pass.

## Deliberately not claimed

`runStartup`, the actual Host plugin, stopped auth CLI and native runtimes are
**not wired to this module yet**. The trusted legacy absence verifier is still a
composition requirement: callers must disable old launch paths and prove absence;
passing an arbitrary boolean callback is not a production cutover procedure.
The synthetic verifier used by tests makes no claim about owner processes.

The assert methods are readiness checks, **not** a solution to check-then-send
races. Per-request reservations, account-change holds, central resolve/publication
and native request adapters must be composed before live use. The previously
confirmed per-native-request renewal requirement is not weakened to pre-input
only. No credentials are handed to the synthetic child processes.

Linux's procfs branch has not been executed on this Windows machine. Power-loss
atomicity, hostile same-user modification resistance and native Pi1.5 inference
compatibility are not established. No real login, owner process termination,
installation/configuration change, push, merge or deployment occurred.
