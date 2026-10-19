---
status: accepted
---

# Provide one non-authoritative view of runner and Control Plane events

pshermes presents a Unified Event Projection joining normalized Pi, Hermes and dsh conversation, tool and progress events with Control Plane delegation, task-state and lifecycle events. This provides a coherent view of multi-agent work and was chosen over only exposing separate linked streams, at the cost of event identity, deduplication and ordering complexity.

This is **not** a central canonical history or authoritative event-sourced conversation log: each native runtime remains authoritative for its own sessions (ADR-0001), and pshermes owns only its coordination metadata. Projected events need source provenance, session and child-task correlation, and enough identity to avoid conflating repeated native notifications. Cross-runner timestamps cannot establish an exact total event order. A missing or repeated event does not prove that a side-effecting tool executed once or not at all.

Runner events use the normalization of ADR-0056, native payloads remain transient outside opt-in debug capture (ADR-0062), and session projections reconcile to native histories under ADRs 0022 and 0037. Required event categories and fields, replay, retention, grouping, ordering, and missing-source UX remain undecided.
