---
status: accepted
---

# Recycle a completed worker before offering its pool slot to another task

After a runner process finishes an exclusively leased task, pshermes does not simply give that same process to a different task. Instead, it safely retires the used process and, if an idle warm slot remains justified by policy, starts a clean replacement before offering that slot to later work. This strengthens isolation against task-specific in-memory state leaking across jobs, trading away some of the lower latency and resource savings of native multi-session process reuse.

The lease and warm-pool abstraction of ADR-0038 remains valid, but *pool slot reuse* does not mean reusing the same process ID. Existing native session histories remain with their owning runtime (ADR-0001); recycling must not erase those histories or terminate other sessions/tasks. Exact termination handshakes, process-level safety checks, and refill timing remain unresolved.
