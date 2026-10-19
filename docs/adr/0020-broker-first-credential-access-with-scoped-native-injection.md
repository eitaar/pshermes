---
status: superseded by ADR-0027
---

# Prefer broker-held secrets with limited injection for native compatibility

Secrets remain centrally managed (ADR-0013). For shared capabilities, the broker should use credentials without exposing raw keys to agent runtimes. A native tool that cannot use a broker may receive only the authorized credential needed for its limited purpose, through a scoped injection path. This trades perfect non-exposure for practical compatibility while preserving per-runtime authorization and minimizing unnecessary distribution.

Injection duration, redaction, process-memory persistence, revocation, and support for native tools needing persistent environment credentials remain uncommitted. Injection cannot guarantee the recipient runtime never records or leaks the key.
