---
status: accepted
---

# Quarantine a runner using removed MCP registrations until an explicit restart

If pshermes removes a centrally managed MCP registration but a native runner is still using configuration loaded before the removal, that runner enters restart-required quarantine and stops accepting new work. The running native process is not silently rebooted: re-enabling new work requires an explicitly initiated, safe restart that removes the stale registration (ADR-0077). This places a clear control boundary around old MCP capabilities, trading availability of unrelated tools for more predictable access control.

Removal itself requires all managed agent work to be stopped (ADR-0104). Quarantine therefore begins with no managed in-flight tool or delegated task, and blocks new work until the explicit safe restart applies the deletion. The previous allowances for in-flight task continuation and new removed-MCP calls during those tasks (ADRs 0086 and 0088) are superseded by ADR-0104. Stale native MCP connections may still exist until restart; quarantine is not proof that the native client has disconnected. Top-level YOLO bypasses call-level central Deny (ADR-0097), but this ADR's operational quarantine on **new work admission** is not automatically waived; its interaction with global YOLO remains a separate design decision. Since native MCP execution bypasses a central execution broker (ADR-0068), quarantine is not proof that an active stale client has lost its connection; where available, verifiable central approval denial and urgent credential revocation require separate treatment.

Emergency credential compromise containment (ADR-0131) is distinct from restart-required quarantine following a managed MCP deletion. Neither constitutes proof of provider-side token revocation.
