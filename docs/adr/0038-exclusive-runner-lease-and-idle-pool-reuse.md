---
status: accepted
---

# Lease each runner process exclusively for active work, then reuse it when idle

A prepared Pi (or other) runner process can be assigned to a single active delegated execution at a time; two independent tasks running simultaneously are assigned separate processes rather than being multiplexed through one active process. When a task finishes and a process is safely returned to an idle, session-isolated state, the process can be reused as a warm candidate. This trades higher concurrent process usage for straightforward work isolation while retaining the benefits of idle-process reuse.

This does not discard native conversation histories (ADR-0001), or authorize interrupting a runner that remains needed by a parent session (ADR-0025). The exact native cleanup/reset contract, whether a runner can be safely reused without restart, and allocation on capacity exhaustion remain open.

Round 9 clarification (ADR-0043): exclusivity and logical pool reuse remain accepted, but the *same operating-system process is not reused across completed tasks*. After a task finishes, the process is recycled; a clean replacement may fill the same warm-pool slot if it is still needed.

Round 10 clarification (ADR-0047): idle speculative capacity is reserved per originating parent, not freely shared with other parents. Reuse means refilling that parent's warm slot after process recycling; it does not grant a different parent access to a reserved idle process.
