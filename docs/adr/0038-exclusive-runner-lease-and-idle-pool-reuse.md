---
status: accepted
---

# Lease each runner process exclusively for active work, then reuse it when idle

A prepared Pi (or other) runner process can be assigned to a single active delegated execution at a time; two independent tasks running simultaneously are assigned separate processes rather than being multiplexed through one active process. When a task finishes and a process is safely returned to an idle, session-isolated state, the process can be reused as a warm candidate. This trades higher concurrent process usage for straightforward work isolation while retaining the benefits of idle-process reuse.

This does not discard native conversation histories (ADR-0001), or authorize interrupting a runner that remains needed by a parent session (ADR-0025). The exact native cleanup/reset contract, whether a runner can be safely reused without restart, and allocation on capacity exhaustion remain open.
