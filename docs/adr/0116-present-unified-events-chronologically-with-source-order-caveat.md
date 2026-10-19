---
status: accepted
---

# Display the unified event projection in primarily chronological order

The default pshermes UI presents normalized runner and Control Plane events as a single time-oriented timeline, using the best available event timestamps rather than organizing the main view around nested parent/child task hierarchy. This gives users a straightforward chronological account across Pi, Hermes, dsh and the Control Plane, at the cost of events sometimes appearing out of the order in which a human would infer causality.

This is a **display ordering**, not a factual total order among independent native systems. The UI must retain source identity and task/session correlation from ADR-0113, and not claim that timestamps alone prove one independent task caused another. Within each native source, source-provided sequence/order should remain visible or be recoverable where known; unclear clock skew, late events and duplicate deliveries must not be silently presented as definitive execution order. Native canonical histories remain authoritative (ADR-0001).

Native source occurrence timestamps take precedence for chronological presentation, and Control Plane receipt time is a labelled fallback if no source time exists (ADR-0120). Late-arriving events are inserted at their historical position using the selected source-time priority (ADR-0126). Disagreeing clocks, invalid timestamps, interactive view stability and an optional task-grouped view remain open.
