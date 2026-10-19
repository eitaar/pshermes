---
status: accepted
---

# Enforce shared tool permissions in a broker and native tool permissions in each runtime

pshermes uses a shared tool catalog with runtime-scoped grants. Shared tool calls (including shared MCP capabilities) are checked through a Control Plane broker; runtime-specific tools remain governed by the runtime's native permission policy. This preserves compatibility with existing tool systems while avoiding unrestricted execution simply because a capability is discoverable.

Approval prompts, credential ownership, enforcement coverage for direct runtime calls, and revocation behavior require separate decisions. The broker must not be described as securing calls that bypass it.
