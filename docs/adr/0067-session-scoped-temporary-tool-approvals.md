---
status: accepted
---

# Permit operation-scoped temporary approvals across one parent session

A user approval can be reused for matching tool invocations throughout the originating parent session, instead of expiring automatically at the end of each child task. It applies only to the specific approved tool, action and resource scope and remains subject to a bounded temporary lifetime and explicit revocation. This reduces repeated approval prompts during iterative delegations while requiring tighter expiration and scope enforcement across long sessions.

An applicable policy denial always wins over a user approval (ADR-0019). Grants are not silently shared between independent parent sessions. The central coordinator may reuse a valid grant when deciding multiple intercepted tool calls and send each as an individual native decision (ADR-0069); this does not assume native runtime implementations support pshermes grant objects. Within an active parent session, matching grants may cover delegated child-task calls (ADR-0072), subject to both child-runner and central denials. Cross-workspace child delegation can reuse a separately scoped authorization within the originating parent session (ADR-0090), without implying blanket permission to execute its tools. Temporary grants do not survive a Control Plane restart, even if a native conversation session resumes (ADR-0094). Already active children may reuse matching parent-granted permissions for a finite continuation after the parent closes (ADR-0114). This does not issue new grants, override denials, or survive Control Plane restart (ADR-0094). Specific expiry defaults and workspace/path matching remain open.
