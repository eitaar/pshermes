---
status: superseded by ADR-0033
---

# Keep secret credentials and native tool settings with each runner

Each agent runner owns its own secret credentials and native tool settings. pshermes no longer acts as a central authority for raw keys across all runners. This supersedes ADR-0013 and ADR-0020, whose central-secret assumptions conflict with the chosen runner independence. Common tool discovery and the broker's permission enforcement (ADR-0003, ADR-0008, and ADR-0019) remain in force; they do not imply shared possession of credentials.

Process-scoped credentials for a runner's own native tools are compatible with this decision. How shared brokered tools authenticate on behalf of a runner without silently borrowing another runner's secrets remains open.
