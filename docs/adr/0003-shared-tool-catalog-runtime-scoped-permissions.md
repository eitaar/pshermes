---
status: accepted
---

# Share tool discovery but scope permissions by runtime

pshermes provides one catalog for discovering MCP tools, skills, and plugin capabilities while granting access independently to each runtime. We chose this over unrestricted sharing to avoid privilege expansion and over wholly separate inventories to reduce duplicated configuration.

This ADR does not yet prescribe whether enforcement occurs in a broker or a runtime adapter, how credentials are isolated, or how user approval is requested. Listing a tool does not grant permission to run it.
