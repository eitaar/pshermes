# Managed native consumer lifecycle — local checkpoint

## Scope

Uncommitted integration work above `71d292f` in `pshermes-codex-contracts`. This is a lifecycle checkpoint, not complete central OAuth delivery or rollout approval.

- Pi's product launcher reserves a consumer ticket and preloads an IPC gate. Native entry waits for Host adoption of the child OS identity; the handoff environment is scrubbed.
- Guarded Hermes refuses attachment to an unregistered backend. It enrolls both its executable launcher and the authenticated `/api/host/identity` server, checks Windows ancestry and fences adoption against process-identity replacement.
- Shutdown seals new admission, awaits registered stops, and records a separate durable completion acknowledgement. Launcher release additionally requires the original Host and all registered consumers to have exited. Failed or unknown cleanup, even if caught before an exit-zero Host shutdown, does not acknowledge completion.
- Hermes shutdown requires successful idle retirement preparation and commit before normal termination. Busy retirement keeps ownership. Windows termination pins the expected process handle; PID/start/boot mismatch does not authorize killing a replacement.
- Shared backend borrowers cannot stop the owner. Disposal awaits asynchronous owner shutdown and preserves its failure.

## Evidence

Fresh full regression, serial execution with isolated Pi 1.4 managed root:

**395 passed / 476 total; 81 skipped; zero failures or cancellations.**

Log: `.superpowers/sdd/2026-11-02-central-auth-integration/lifecycle-regression.log` (1,264,503 ms).

Ten added cases cover lifecycle adoption/sealing, actual child shutdown, caught cleanup failure, Pi's product launcher gate, real Cordis disposal, distinct Hermes launcher/server PIDs, busy retirement, shared async shutdown and Windows process identity. Existing invalid-state tests now reject impossible shutdown acknowledgements; adoption rejects an expected identity replaced before enrollment.

Targeted RED/GREEN logs in the same directory preserve missing-implementation failures and the cleanup-acknowledgement defect. The final focused consumer ownership run passes 3/3; busy retirement passes separately 1/1.

## Findings resolved during verification

Installed Cordis unloads separate effects concurrently and logs disposer failures. Reverse registration order is not a cross-effect ordering guarantee. The actual Cordis test therefore verifies concurrent new-start refusal and completed cleanup before disposal resolves; durable acknowledgement, not `fiber.dispose()` success alone, controls release.

PowerShell invocation of an executable through a pipeline fails with `CantActivateDocumentInPipeline` in the minimal fixture environment without `PATHEXT`. The process termination helper uses `ProcessStartInfo` with `UseShellExecute=false`, checks the result and retains process identity protection. Failed probes' synthetic backend processes were cleaned up; the synthetic fixture now exits if its owning test Host dies.

## Qualification limits

- The Hermes lifecycle test uses the actual product launcher, real Python launcher/server processes and an authenticated synthetic retirement API. It does not establish full installed Hermes Gateway/worker retirement or live provider behavior.
- The Pi lifecycle test uses the actual product launcher and a synthetic RPC entry. Existing native Pi startup regression also ran, but central OAuth request integration is still the next task.
- Guarded Hermes process ownership currently refuses unsupported platforms before spawning; this checkpoint qualifies Windows only. Linux ownership inspection elsewhere is not equivalent to Linux Hermes lifecycle qualification.
- Pending or uncertain launches remain blocking, without TTL reclamation. Legacy commissioning and recovery are not inferred from a missing listener or an exit code.
- No real login, owner installation/configuration changes, deployment, push or independent final review occurred. Per-request authentication, durable request reservations, account CLI and full three-Harness integration remain unfinished.
