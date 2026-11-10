# Confirmed Windows tree stop

## Goal and evidence

Complete guarded shutdown without changing native dsh's five-second disposal deadline. A qualified live stop retained ownership; the instrumented offline baseline completed in 4.797 seconds. Repeated Windows helper launches consume approximately 640 ms after the first tree termination. These measurements do not establish the exact cause of historical failed stops.

## Approaches

1. Extend native shutdown or pre-drain only from the acceptance controller: rejected; it changes the acceptance protocol rather than repairing product cleanup.
2. Batch termination only: preserves behavior but saves only the second helper startup and still needs a separate exit query.
3. Confirm exact process exit within a handle-fenced launcher/descendant batch: selected by the implementer under the user's delegated engineering discretion. Preserve the single-target interface; add an optional already-adopted descendant identity. No dependencies or native runtime patches.

## Contract

Validate both identities before side effects. Acquire and validate matching process handles before killing the parent; hold them through termination and exit verification. OS-confirmed absence or identity mismatch never authorizes killing a replacement. Inspection/access failures reject. Terminate parent first, skip an already-exited retained descendant, and require each matching retained handle to signal exit. Use one shared bounded wait budget, not a fresh allowance per process.

Keep Node launcher exit acknowledgment and a fresh protected ownership confirmation. Only omit the extra native PID query when the successful batch actually included the current native identity. An earlier memoized stop without that identity must retain the existing fallback verification. Preserve retirement admission, uncertainty fencing and every failed preview.

## Scope and acceptance

Change `src/process-identity.js`, `src/backend.js` and their Windows tests in `packages/pshermes-hermes-adapter`. Test both-target exit, stale start/boot, absent parent/live descendant, overlapping tree, invalid second target, helper failure and success-with-live-target refusal. Re-run the instrumented native adapter fixture, default/native suites and an independently reviewed fresh live restart acceptance. No merge/readiness claim before those gates pass.
