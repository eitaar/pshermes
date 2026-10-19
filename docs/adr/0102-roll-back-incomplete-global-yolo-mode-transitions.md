---
status: accepted
---

# Roll back every participating runner after a partial global YOLO transition failure

If the requested Top-level YOLO switch cannot be applied and verified across all managed harnesses, pshermes attempts to restore each already-modified native runner and central policy state to their prior execution profile rather than continuing in a partially enabled mode. This is the operational counterpart of the all-or-nothing contract (ADR-0099), preserving predictable behavior at the cost of needing reversible runner-specific transitions and saved prior-state information.

Work admission must be held during the transition so mixed native permissions do not silently apply to newly dispatched jobs. Rollback is best-effort and must be verified per runner; if restoration is incomplete or unverifiable, pshermes reports an explicit inconsistent/recovery-required state and keeps new work blocked rather than claiming the previous profile was restored. Neither uncertain side effects nor pending tool outcomes may be retried automatically. Persistent user YOLO intent (ADR-0100) is separate from effective activation and must not be misreported as completed.

Exact rollback checkpoints, native settings backups, task continuation during transition, and recovery actions after irreversible runner changes remain open.
