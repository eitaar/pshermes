---
status: accepted
---

# Reserve idle prewarmed processes for the requesting parent

When two independent parent sessions predict demand for the same harness, each prewarm request targets an independent idle runner reservation, rather than allowing both parents to claim one shared unassigned process. A release request from one parent affects only its reservation; another parent's prewarmed process remains protected. This favors unambiguous ownership and isolation at the cost of additional memory and potentially lower utilization of idle processes.

The per-runner speculative process limit in ADR-0041 still applies across all parents: not every request is guaranteed a warm reservation when the limit is reached. Runner leases remain exclusive during real work (ADR-0038), and task-completed processes are recycled before a reserved slot is refilled (ADR-0043). Reservation contention uses first-come admission (ADR-0051), while unexpected parent exit reclaims unused reservations (ADR-0052). Detailed fairness under simultaneous requests and accurate parent-exit detection remain open.
