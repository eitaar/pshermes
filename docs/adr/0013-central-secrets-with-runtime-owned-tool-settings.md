---
status: superseded by ADR-0027
---

# Keep secret credentials centrally and tool settings with each runtime

A central credential store is the authority for secret keys and similar credentials, while each agent runtime retains its tool configuration and native tool settings. This separates secret ownership from runtime behavior, reduces duplicated secret storage, and retains native tool compatibility. Centrally held secrets must not imply that all runtimes can use them: the runtime-specific permissions and shared-tool broker boundaries from ADR-0003 and ADR-0008 still apply.

The exact mechanism for providing a credential to a native tool that cannot call the broker, including exposure, revocation, and persistence, is a separate decision.
