---
status: accepted
---

# Use configurable risk-based approval for tool execution

pshermes uses risk-based approval rules driven by configuration rather than requesting approval for every shared tool call or relying only on static allowlists. The shared-tool broker applies its configured risk/permission checks; native runtime-specific tools continue to use their runtime's policy. Higher-impact operations can require an explicit user approval even when a capability appears in the shared catalog.

Applicable explicit denials override grants (ADR-0019), and temporary approval grants may be used for the originating session (ADR-0067), subject to bounded tool/action/resource scopes. Risk categories, unavailable-user behavior, and fine-grained expiry/revocation still require definition.
