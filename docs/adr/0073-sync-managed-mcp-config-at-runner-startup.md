---
status: accepted
---

# Apply MCP registration changes at runner startup or controlled restart boundaries

pshermes projects managed MCP registrations into each runner's native MCP client configuration when that runner starts or safely restarts, not via an automatic hot-reload of already active runner connections. This simplifies state transitions and minimizes disruption to active native MCP calls but delays newly added servers and removed registrations from taking effect in existing runner processes.

The managed configuration source remains canonical (ADR-0068); unrelated native settings are retained. A user explicitly initiates a runner restart to apply changes rather than pshermes scheduling automatic restart when idle (ADR-0077). A configuration edit must not be misrepresented as immediate execution revocation for a running native MCP client. Removing an MCP server registration is disallowed while any managed AI job remains active (ADR-0104), so there is no ordinary in-flight deletion to reconcile. Affected native clients still require explicit safe restart to apply the removal. Urgent credential revocation, external configuration drift, atomic update/rollback, and per-runner reload semantics are separate decisions.
