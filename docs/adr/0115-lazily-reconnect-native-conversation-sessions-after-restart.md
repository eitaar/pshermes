---
status: accepted
---

# Reconnect native conversations on demand after Control Plane restart

After a local pshermes Control Plane restart, it restores the session index and available cached, read-only views without eagerly connecting to or resuming every known Pi, Hermes and dsh conversation. A native session is reconnected through its own runtime only when the user opens it or an actual operation requires it. This favors a light startup over immediately fresh session status, at the cost of a first-access delay.

Reconnection must use the owning native session mechanism and reconcile the cached view with canonical native history (ADRs 0001, 0006 and 0037), not recreate model state from a projected transcript. Opening a session does not automatically replay a user message, rerun a tool, or start a child task. An unavailable native session remains visibly cached/stale rather than assumed current.

This policy concerns conversation-session reconnection, not the independent recovery of durable child task progress, runner capability/readiness checks, or validation-only startup of native harnesses for persistent global YOLO (ADR-0112). A user turn targeting a lazily reconnected session is gated until native identity and canonical history have been verified/reconciled (ADR-0119), with explicit confirmation for any proposed native session rebinding (ADR-0015). Unsent input pending reconciliation can survive a Control Plane restart but must not resume transmission without deliberate user action (ADR-0123). Native ID validation, access triggers, caching freshness, process launch on demand and reconciliation error UX remain open.
