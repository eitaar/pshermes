---
status: accepted
---

# Reconcile streamed projections periodically and at lifecycle boundaries

pshermes keeps its session projection responsive through runner event streams while periodically comparing the projection against the owning runtime's canonical history. It also reconciles at meaningful lifecycle boundaries such as completing a turn and recovering a connection. This favors early detection of lost or misordered events even in long-running turns, at the cost of additional native history reads.

The unified cross-runtime event projection (ADR-0113) remains non-authoritative: per-session history is still reconciled with its native owner. After startup, lazy reconnection (ADR-0115) triggers history checks for accessed sessions, and new user turns require that initial reconciliation to finish (ADR-0119). Interval, incremental fetch, deduplication and unavailable snapshot API handling remain open. The cached snapshots of ADR-0023 stay non-authoritative.
