---
status: accepted
---

# Quarantine a runner using removed MCP registrations until an explicit restart

If pshermes removes a centrally managed MCP registration but a native runner is still using configuration loaded before the removal, that runner enters restart-required quarantine and stops accepting new work. The running native process is not silently rebooted: re-enabling new work requires an explicitly initiated, safe restart that removes the stale registration (ADR-0077). This places a clear control boundary around old MCP capabilities, trading availability of unrelated tools for more predictable access control.

Already running child tasks and native sessions are not silently cancelled or treated as complete merely because quarantine begins; their in-flight behavior and when a controlled shutdown may occur are separate decisions. Since native MCP execution bypasses a central execution broker (ADR-0068), quarantine is not proof that an active stale client has lost its connection; where available, verifiable central approval denial and urgent credential revocation require separate treatment.
