---
status: accepted
---

# Ask the user about tool actions whose effects cannot be classified

If pshermes cannot reliably classify a proposed tool call's effects or resource boundaries, the Central Approval Coordinator escalates it to an explicit user approval rather than automatically denying unknown actions. This permits legitimate build commands and complex workflows that a simple rule engine cannot statically classify, at the cost of asking users to judge uncertain consequences. Applicable explicit denials always override a human grant (ADR-0019), and the native tool remains blocked until a valid scoped answer is supplied (ADR-0069).

Unknown consequences are not the same as ordinary workspace-confined edits (ADR-0076). The approval prompt must disclose the uncertainty and known target details without claiming complete effect knowledge. A granted request authorizes only the particular requested execution/scope, not arbitrary future unknown commands. Configured sensitive files and resources require explicit human approval even when located inside an otherwise auto-approved working directory (ADR-0085). Behavior for requests whose effects cannot be represented or safely scoped, approval matching, and post-execution auditing remain to be specified.
