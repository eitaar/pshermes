---
status: superseded by ADR-0039
---

# Apply a maximum idle TTL with prediction-informed early eviction

For an unused speculative runner, pshermes uses a configured maximum idle TTL: reaching that limit makes it eligible to exit even when the original prewarm prediction was positive. Before the maximum is reached, the Control Plane may evict early when the predictor and observed conversation state imply demand has dropped. This bounds speculative resource retention while allowing earlier reclamation when context changes.

A runner with active sessions, child tasks, or required parent liveness is never terminated just because a speculative idle TTL expires; the TTL applies only while the process is actually idle. No routine notification is required for quiet speculative process release. The precise eviction reevaluation mechanism is not decided: Q34 stops *prewarm-target prediction* once the relevant runner is already ready, while eviction may require different observations. The relationship between model calls after warmup and eviction remains an explicit open decision.
