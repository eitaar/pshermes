---
status: superseded by ADR-0068
---

# Dispatch authorized shared-tool calls to the target runner's adapter

For shared tool capabilities, the Control Plane broker discovers the requested capability and enforces relevant runtime-scoped permissions before dispatching to the authorized local runner's tool adapter for execution. This retains compatibility with native tool settings and can reduce duplication of tool machinery. The dispatch flow must not bypass explicit denials or configurable approval requirements.

This is an execution-placement decision, not a decision that secrets must originate with each runner: the canonical configuration source is addressed separately in ADR-0033. Adapter contracts, enforcement for native calls that bypass the broker, and broker-to-runner error reporting remain open.

Superseded: pshermes synchronizes MCP registrations while native harness MCP clients execute calls directly (ADR-0068). Central approval does not imply central tool execution (ADR-0069).
