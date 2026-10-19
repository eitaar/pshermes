---
status: accepted
---

# Apply MCP registration changes at runner startup or controlled restart boundaries

pshermes projects managed MCP registrations into each runner's native MCP client configuration when that runner starts or safely restarts, not via an automatic hot-reload of already active runner connections. This simplifies state transitions and minimizes disruption to active native MCP calls but delays newly added servers and removed registrations from taking effect in existing runner processes.

The managed configuration source remains canonical (ADR-0068); unrelated native settings are retained. A configuration edit must not be misrepresented as an immediate execution revocation for a running native MCP client. Urgent access removal, whether active sessions need to be stopped, conflicting edits, atomic update/rollback, and per-runner reload semantics are separate decisions.
