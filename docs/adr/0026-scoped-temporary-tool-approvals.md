---
status: accepted
---

# Permit limited-duration and operation-scoped approval grants

For tools requiring user approval under the configuration-driven risk policy, pshermes supports temporary grants constrained to specified tools, actions, and scopes instead of requiring every repeated invocation to be approved separately. This reduces approval friction during iterative workflows, while leaving explicit denies authoritative under ADR-0019. A grant does not authorize expanded privileges beyond its declared scope.

Grant persistence, expiration strategy, workspace/path coverage, revocation, and whether runtime-native approvals can share the grant remain to be specified.
