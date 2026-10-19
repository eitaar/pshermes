---
status: accepted
---

# Bound speculative instances separately per runner type

pshermes enforces configurable per-runner prewarm instance limits (for example, one idle Pi candidate and one idle dsh candidate) instead of requiring a single global resource-budget scheduler. This keeps limits comprehensible and straightforward to enforce for the local-only initial design. The limits govern speculative idle capacity, not whether a real user-authorized task can ever create an additional process.

Prewarm capacity defaults and overall resource-pressure behavior remain open. When the only instance is busy with real work, a second authorized task may start an additional runner (ADR-0045); the speculative pool cap is not a hard concurrency cap. The exclusive-leasing policy in ADR-0038 applies regardless.

Round 10 clarification (ADR-0047): the limit applies to the total idle speculative instances of that runner type across all parents. Per-parent reservations do not override this global-per-runner cap; a parent can have no reserved process when capacity is exhausted. Ordinary authorized task execution can still attempt a cold start separately.
