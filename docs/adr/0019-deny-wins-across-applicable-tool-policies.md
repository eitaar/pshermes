---
status: accepted
---

# A tool call is denied if any applicable enforcing policy denies it

For any tool call that is covered by the pshermes Native Approval Bridge (ADR-0069), the action is denied if either the Central Approval Coordinator or any applicable native runtime policy denies it. A user approval or positive grant in one system never overrides another system's explicit denial; all applicable approvals must be satisfied. This favors least privilege over opportunistic policy bypass.

This Deny Wins rule remains authoritative for the ordinary centrally enforced execution profile. Its *central-policy precedence requirement only* is explicitly superseded within active Top-level YOLO by ADR-0097: that profile bypasses central allow/ask/deny policy, including central Deny. This does not repeal ordinary-mode rules, remove OS restrictions, or imply that an independently unchangeable native denial was actually bypassed. This rule applies only where pre-execution interception actually exists. pshermes must not claim centralized enforcement for native tool paths that do not pass through an effective gate, or for actions outside tool execution. Rule precedence, approval scope and audit logging remain open.
