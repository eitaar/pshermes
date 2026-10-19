---
status: accepted
---

# Permit operation-scoped temporary approvals across one parent session

A user approval can be reused for matching tool invocations throughout the originating parent session, instead of expiring automatically at the end of each child task. It applies only to the specific approved tool, action and resource scope and remains subject to a bounded temporary lifetime and explicit revocation. This reduces repeated approval prompts during iterative delegations while requiring tighter expiration and scope enforcement across long sessions.

An applicable policy denial always wins over a user approval (ADR-0019). Grants are not silently shared between independent parent sessions, and they do not imply that every runtime's own native approval mechanism recognizes the same grant. Time-limit defaults, workspace/path scope matching, grant persistence and whether already detached child tasks may use an expiring or ended parent-session grant remain unresolved.
