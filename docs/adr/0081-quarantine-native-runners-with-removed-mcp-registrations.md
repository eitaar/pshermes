---
status: accepted
---

# Quarantine a runner using removed MCP registrations until an explicit restart

If pshermes removes a centrally managed MCP registration but a native runner is still using configuration loaded before the removal, that runner enters restart-required quarantine and stops accepting new work. The running native process is not silently rebooted: re-enabling new work requires an explicitly initiated, safe restart that removes the stale registration (ADR-0077). This places a clear control boundary around old MCP capabilities, trading availability of unrelated tools for more predictable access control.

Already running tasks continue under their existing native loop and applicable approval policy, without automatic cancellation; quarantine blocks new independent work and remains until an explicit restart (ADR-0086). Continuing does not prove that stale MCP connections have been revoked. Whether a further call to the removed MCP within an already running task is permitted or denied requires a separate explicit policy (Q90). Since native MCP execution bypasses a central execution broker (ADR-0068), quarantine is not proof that an active stale client has lost its connection; where available, verifiable central approval denial and urgent credential revocation require separate treatment.
