---
status: accepted
---

# A tool call is denied if any applicable enforcing policy denies it

A shared tool call is blocked when either the broker policy or any participating native runtime policy explicitly denies execution. A user approval or a positive grant in another policy does not override that denial. Where multiple policies require approval, their requirements must all be satisfied. This favors predictable least privilege over opportunistic policy bypass.

This applies where policies can actually be enforced; pshermes must not claim broker enforcement for native execution paths that bypass the broker. Rule precedence within policy configuration, approval scope, and logging remain open.
