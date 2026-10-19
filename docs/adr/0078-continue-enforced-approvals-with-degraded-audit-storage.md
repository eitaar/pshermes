---
status: accepted
---

# Keep centrally enforced tool decisions available if audit storage fails

If the local approval-audit writer cannot persist a record (for example, because of a full disk), pshermes enters an explicitly visible degraded audit mode while continuing to evaluate and enforce the same allow/ask/deny policy. It must not silently label unaudited decisions as durably recorded, and the operator should be able to identify the interval for which audit coverage may be incomplete. This prioritizes availability over strict audit completeness.

This is not permission to bypass a broken approval coordinator, missing native interception hook, stale grant, or an explicit deny; those retain the fail-closed behavior of ADR-0069. When audit persistence is available again, pshermes records a durable gap marker for the affected interval, rather than attempting to reconstruct all missing decisions from volatile memory (ADR-0087). Exact gap boundary precision, alert severity, retention, and what minimal non-sensitive diagnostic signal survives the failure still require definition.
