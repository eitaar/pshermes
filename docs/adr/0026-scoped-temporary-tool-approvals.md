---
status: accepted
---

# Permit limited-duration and operation-scoped approval grants

For tools requiring user approval under the configuration-driven risk policy, pshermes supports temporary grants constrained to specified tools, actions, and scopes instead of requiring every repeated invocation to be approved separately. This reduces approval friction during iterative workflows, while leaving explicit denies authoritative under ADR-0019. A grant does not authorize expanded privileges beyond its declared scope.

Approved grants may be reused only within the originating parent session (ADR-0067), respecting their operation/resource scope and temporary expiry. The Central Approval Coordinator can evaluate an applicable pshermes-held grant on each intercepted native tool call (ADR-0069) and return an individual native approval; the native harness need not store the grant itself. Grant persistence, exact time-to-live, workspace/path coverage, explicit revocation, and detached-child behavior after the parent session closes remain unresolved.
