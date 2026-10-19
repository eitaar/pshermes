---
status: accepted
---

# Reconcile streamed projections periodically and at lifecycle boundaries

pshermes keeps its session projection responsive through runner event streams while periodically comparing the projection against the owning runtime's canonical history. It also reconciles at meaningful lifecycle boundaries such as completing a turn and recovering a connection. This favors early detection of lost or misordered events even in long-running turns, at the cost of additional native history reads.

The periodic interval, ability to fetch incremental history, deduplication/reordering rules, and behavior when the runner's snapshot API is unavailable remain undecided. The cached snapshots of ADR-0023 stay non-authoritative.
