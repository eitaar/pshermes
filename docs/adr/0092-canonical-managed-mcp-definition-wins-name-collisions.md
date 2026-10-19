---
status: accepted
---

# Prefer the central MCP registration when a native runner has the same server name

When pshermes synchronizes a centrally managed MCP server registration to a native runner, the central definition takes precedence if the runner already has an MCP entry with the same registration name but different connection settings. This deliberately favors predictable centrally managed configuration over stopping synchronization for every native naming conflict. The decision is about MCP **server registration identities** (distinct from central .env key ownership in ADR-0066); all unrelated native entries remain preserved under ADR-0068.

A collision must be recognized and the replacement must be visible to the user; the previous runner-owned registration should not be silently lost without an opportunity for recovery. The replacement becomes effective at the runner's next explicitly initiated safe restart, not through an unrequested hot reload (ADR-0077). Deletion and native configuration projection use a prepare-and-validate step for all affected runners (ADR-0108). The merge must avoid duplicate keys and partial invalid native configuration; naming normalization, reversibility, and whether a user can explicitly rename or transfer ownership are implementation questions. A central registration does not authorize any individual tool invocation.
