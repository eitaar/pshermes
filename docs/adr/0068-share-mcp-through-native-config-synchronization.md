---
status: accepted
---

# Share MCP registrations by synchronizing native client configurations

pshermes maintains one canonical set of MCP server registrations and per-harness eligibility. It projects the allowed registrations into each supported runner's native MCP client configuration rather than intercepting, proxying, or dispatching every MCP tool execution through a pshermes Tool Broker. Pi, Hermes, and dsh use their own native MCP clients to communicate directly with the registered server. This preserves native harness behavior and avoids a permanent extra execution hop, at the cost of per-harness configuration translation, drift detection and reconciliation.

The phrase "Shared Tool" in this context means a shared MCP registration/configuration, not a centrally executed capability. pshermes must not assume all harnesses use an identically named mcp.json or an identical schema; adapters translate into the actual supported native configuration form. Non-MCP native tools remain native. Existing local configurations outside pshermes-managed entries must be preserved, except when an unmanaged native registration uses exactly the same registration name as a centrally managed MCP entry: the central definition wins at synchronization (ADR-0092). Runtime-scoped eligibility controls what gets distributed, but distributing a registration does not constitute per-call execution authorization. Secret provisioning remains governed by ADR-0033 and later environment-sync decisions.

This supersedes ADR-0008 (broker-enforced shared tool calls) and ADR-0032 (broker-authorized adapter-dispatched shared calls). Native per-call approvals are addressed independently in ADR-0069. Managed MCP registrations are synchronized at runner startup or a controlled restart rather than live-reloaded (ADR-0073). Applying queued MCP changes requires an explicit user-initiated runner restart (ADR-0077). Profile scope, install-time validation, atomic sync, credential transport, unsupported MCP client behaviors and removal/revocation of already-running connections require further design.
