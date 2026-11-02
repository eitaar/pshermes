# Guarded startup wiring — offline verification

Date: 2026-11-02. Local source follow-up to ownership foundation `8e90919`.
**Not rollout-ready:** after any guarded launch attempt, ownership remains held,
including after exit zero, until native consumer cleanup/recovery is qualified.
Do not enable this on the owner's active installation yet.

## Connected paths

- `src/startup.js`: `--guarded`, or an existing fixed `.pshermes-ownership`
  directory, requires startup ownership before preparation. Missing commission
  refuses; no `--stopped` or free-port shortcut creates authority. Existing
  unguarded installations retain their previous behavior. `--check` remains
  read-only and does not establish ownership or readiness.
- Launcher ownership is rechecked before publication and spawn. Pre-launch
  failure releases only its own reservation. Loss of ownership cannot delete
  the replacement record; simultaneous primary/cleanup failures retain both.
- The default launcher preloads `src/host-bootstrap.js` in the actual child Node
  process, before executing the native entry. That process claims ownership and
  waits for parent approval over its private IPC channel. The parent verifies
  stored Host identity, actual OS liveness and the spawned PID before approval.
  Missing, malformed, stale or disconnected handoff refuses entry; no fallback.
- Bootstrap nonce travels only in the private launch environment, not command
  arguments or logs, and is removed before native entry/descendant creation.
  IPC exchanges carry only protocol type/PID, not OAuth credentials.
- `src/index.js` independently calls `assertManagedHost` before central-model
  preparation, storage or adapter mounting. Direct native initialization against
  a guarded registry without this process's valid claim refuses.
- `withStoppedOwnership(directory, operation)` holds repair exclusion across a
  trusted stopped mutating operation, blocking competing startup. It refuses
  before invoking the operation when startup/Host ownership exists. This is the
  integration boundary for a future auth CLI, **not a delivered auth CLI**.

The installed dsh source was read to confirm its `runCli` awaits `runProfile`,
which calls `boot` in that process and leaves lifetime to its mounted plugins.
This is source evidence, not a new full-native guarded boot qualification.
Ownership approval is not dsh `appReady`, WebUI readiness or model readiness.

## Fresh evidence

Whole default regression: **385 passed / 466 total, 81 skipped, zero failures**,
including all **9 new guarded-startup tests**, the earlier 8 ownership tests and
34 auth-core/provider tests. Existing installed model-schema/Pi startup checks
used a disposable managed Pi1.4 root; no owner installation marker was changed.
Log: `.superpowers/sdd/2026-11-02-guarded-startup/regression.log`.

New tests cross actual `runStartup`, its default Node spawning/preload/IPC path,
real protected storage and OS process identity, plus direct adapter refusal.
The successful child entry is a synthetic script asserting admitted ownership
and absence of the nonce; it is **not** a booted native dsh profile. Negative
forked-child probes prove stale nonce, missing approval and malformed approval
never reach that entry. Other controls cover repair/start exclusion, read-only
check, uncommissioned refusal, pre-launch cleanup, uncertain launch, replacement
ownership before publication, and preservation of primary plus cleanup errors.

Observed failures before implementation/correction: missing startup exclusion,
direct adapter reaching preparation, missing child bootstrap, and swallowed
primary errors on cleanup failure. Focused and full reruns are green.

Node parse checks and package dry-run pass. Package contents include both private
bootstrap modules but no control state, tests or credentials. Active diagnostics
found no errors; two CLI-console warnings were marked false positives because
these are deliberate fixed/redacted CLI output and safety warnings. Parent review
only; no independent review or native-version-upgrade acceptance is claimed.

## Remaining gates

1. Register actual Pi/Hermes consumer launches and qualify complete shutdown;
   only then release after a Host launch. Current retained ownership intentionally
   prevents another guarded start/repair, even if the Host has exited.
2. Implement/prove legacy cutover and supported recovery. There is no new public
   commissioning or force-unlock command. A test callback returning true is not
   a legacy-absence procedure.
3. Compose request reservations/account holds and central renewal/publication
   with all three native request paths. The confirmed **per-model-request**
   renewal requirement remains unchanged. Readiness checks do not close the
   check-to-send race or stop an already dispatched request.
4. Qualify actual guarded dsh profile/plugin readiness, native cleanup, intended
   Pi version, auth CLI/UI and finally explicitly authorized real sign-in/rollout.

Owner processes/configuration, standalone Pi and installed native code were not
changed. No real authentication, inference, push, merge or deployment occurred.
