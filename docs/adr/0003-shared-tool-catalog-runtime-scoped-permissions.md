---
status: accepted
---

# Share tool discovery but scope permissions by runtime

pshermes provides one catalog for discovering MCP tools, skills, and plugin capabilities while granting access independently to each runtime. We chose this over unrestricted sharing to avoid privilege expansion and over wholly separate inventories to reduce duplicated configuration.

Shared MCP registrations are distributed as harness-specific native MCP client configuration (ADR-0068), not executed through a central tool broker. Discovery may include skills or plugins, but their native installation or distribution is not implied by MCP configuration synchronization. Runtime-scoped eligibility remains distinct from permission to execute a particular tool. Native pre-execution approvals are coordinated separately (ADR-0069).
