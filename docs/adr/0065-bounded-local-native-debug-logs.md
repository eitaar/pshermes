---
status: accepted
---

# Retain sanitized native events in bounded local debug logs

When debug mode is explicitly enabled, pshermes records native runner events to bounded local disk logs rather than relying only on an in-memory ring buffer. This preserves diagnostic evidence across a Control Plane crash or restart, at the cost of increased disk usage and additional responsibility for local data protection. Outside debug mode native payloads remain transient (ADR-0062).

Debug logging must redact secrets and sensitive values, enforce local access permissions, have bounded size and retention and support secure cleanup. Logged native events are diagnostic evidence only; they do not replace a native runner's canonical history (ADR-0001), nor make an unknown child-task outcome safe to retry (ADR-0011). The log format, redaction details, quotas and deletion time are still undecided.
