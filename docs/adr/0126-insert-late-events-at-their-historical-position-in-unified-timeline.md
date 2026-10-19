---
status: accepted
---

# Insert late-arriving events at the source-time position of the unified timeline

When an event is delivered late, the default Unified Event Projection UI inserts it at its chronologically appropriate position based on the chosen occurrence-time-first ordering rather than appending it as the newest event solely because it arrived recently. This lets the projected timeline reconstruct a useful history despite delayed Pi, Hermes, dsh or Control Plane notifications, at the cost of earlier rendered portions changing over time.

The source timestamp has priority and a missing source timestamp uses a visibly labelled receipt-time fallback (ADR-0120). Event source identity, available native sequence and task correlation remain intact; historical insertion is a display/projection update only and never rewrites a runtime's canonical conversation history (ADRs 0001, 0113 and 0116). No false precise causal ordering or assertion that a side-effecting native tool executed exactly once may be derived from display position.

UI position stability while scrolling, time skew or inaccurate native clocks, late-event badges, deduplication, and reconstruction from history checkpoints remain to be specified.
