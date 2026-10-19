---
status: superseded by ADR-0104
---

# Deny subsequent tool calls to removed MCP registrations from already-running tasks

When pshermes deletes a managed MCP registration, new invocations of that MCP server are denied even if an existing task continues in a quarantined native runner that still has the previous MCP configuration loaded. Already-started tool calls may settle according to native execution behavior; a new call after removal is not grandfathered by task start time. This favors immediate central revocation intent over guaranteeing that a task can keep using its original MCP dependencies.

Because MCP tool execution remains native (ADR-0068), enforcement requires a verified native pre-execution approval gate or another effective native disablement path. If the runner cannot reliably prevent additional calls to the removed registration, pshermes must not claim successful revocation or allow an affected task to proceed as though the removed capability is blocked; it must contain or stop affected execution through supported native controls. This is a narrowing of the in-flight completion allowance in ADR-0086, not a change to the choice of manual safe restart in ADR-0077. A paused or cancelled native task must not be falsely marked completed and uncertain outcomes must never be automatically retried.

This central call-level Deny is explicitly superseded while the requested Top-level YOLO profile is effectively active (ADR-0097): central approval Deny does not apply in that profile. The removed registration does not reappear in the canonical MCP catalog, and any existing restart quarantine is a distinct operational state whose YOLO interaction still requires a separate choice. Mapping a changing native MCP tool name to its former registration, in-flight races, connection shutdown, and loss of approval bridge health require explicit implementation validation.

Superseded for managed deletion: under ADR-0104 no active managed task can be present when a registration is removed, so per-call removal revocation within an already-running task is not part of the supported normal lifecycle. Native drift or out-of-band credential revocation remain separately handled exceptional cases.
