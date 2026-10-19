---
status: accepted
---

# Use configurable risk-based approval for tool execution

pshermes uses configuration-driven risk rules rather than requiring a human to answer every eligible native tool call. For pshermes-managed sessions, native approval bridges submit covered pre-execution tool calls for a central decision by default (ADR-0069). The central decision can automatically permit permitted low-risk operations or escalate others to human approval; native harness policy remains independently enforcing. Centrally synchronized MCP registration is not execution authorization (ADR-0068).

Applicable explicit denials override grants (ADR-0019), and temporary approval grants may be used for the originating session (ADR-0067), subject to bounded tool/action/resource scopes. Initial automatic decisions use deterministic rules, with out-of-workspace actions escalating to human approval absent a more specific rule (ADR-0071). Human approval may remain pending for a finite deadline while the UI is absent (ADR-0070). Risk categories, safe path classification, and fine-grained expiry/revocation still require definition.
