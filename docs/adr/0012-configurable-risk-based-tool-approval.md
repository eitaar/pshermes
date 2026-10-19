---
status: accepted
---

# Use configurable risk-based approval for tool execution

pshermes uses risk-based approval rules driven by configuration rather than requesting approval for every shared tool call or relying only on static allowlists. The shared-tool broker applies its configured risk/permission checks; native runtime-specific tools continue to use their runtime's policy. Higher-impact operations can require an explicit user approval even when a capability appears in the shared catalog.

Risk categories, deny-versus-approval precedence, approval lifetime, and behavior when the user cannot approve are not yet defined.
