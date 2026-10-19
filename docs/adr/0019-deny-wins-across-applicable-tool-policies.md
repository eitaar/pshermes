---
status: accepted
---

# A tool call is denied if any applicable enforcing policy denies it

For any tool call that is covered by the pshermes Native Approval Bridge (ADR-0069), the action is denied if either the Central Approval Coordinator or any applicable native runtime policy denies it. A user approval or positive grant in one system never overrides another system's explicit denial; all applicable approvals must be satisfied. This favors least privilege over opportunistic policy bypass.

This rule remains authoritative for the ordinary centrally enforced execution profile. A separately proposed Top-level YOLO unrestricted profile (ADR-0096) is not yet defined sufficiently to decide its precedence or which protection boundary it may alter; no implicit exception is granted by merely naming that mode. This rule applies only where pre-execution interception actually exists. pshermes must not claim centralized enforcement for native tool paths that do not pass through an effective gate, or for actions outside tool execution. Rule precedence, approval scope and audit logging remain open.
