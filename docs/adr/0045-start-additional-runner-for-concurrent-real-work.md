---
status: accepted
---

# Launch an additional runner when the current process is exclusively busy

When the available Pi or another selected runner process is leased to active work, a second authorized request starts a separate local runner instead of waiting behind the first task. This preserves concurrent progress while respecting the exclusive-use rule from ADR-0038. The limit on speculative warm processes from ADR-0041 is not a limit on real task concurrency; higher local resource usage is the trade-off for reduced queuing delay.

If the additional runner cannot start, report the failure immediately instead of silently substituting another runtime or enqueuing the request (ADR-0048). Resource admission checks, overall maximum active concurrency, and native runner launch feasibility remain to be determined.
