---
status: superseded by ADR-0104
---

# Let already-running tasks complete while their runner awaits MCP configuration restart

When an MCP registration removal quarantines a runner, work already in flight may continue through its existing native agent loop and completion path under the same central and native approval checks. The Control Plane does not automatically stop such work, but does not admit new, independently initiated work onto the quarantined runner. This avoids discarding otherwise useful delegated progress while maintaining the restart-required state defined by ADR-0081.

The still-running process may retain a previous MCP client configuration, so quarantine and completion do not imply immediate technical disconnection from a removed MCP server. A user-initiated safe restart is still needed to apply the deletion (ADR-0077). An in-flight task's new invocations of a removed MCP are denied (ADR-0088); calls already underway are not reclassified as new calls merely because the registration changed. If the runner cannot enforce denial for subsequent calls, the Control Plane must not let affected execution continue as if the central policy were effective. An explicit deny or broken central approval gate remains authoritative; a task ending while pshermes is disconnected is not assumed to have a known successful outcome.

Superseded: ADR-0104 prohibits any managed MCP registration deletion until all managed AI work is inactive; in-flight tasks therefore cannot normally coexist with a newly permitted deletion. External unauthorized configuration changes are an exception/error path, not a reason to grandfather removed-MCP execution.
