---
status: accepted
---

# Cancel a global YOLO transition attempt after a bounded wait for active tool calls

If an already-running native tool invocation does not reach an approved safe boundary within a configurable finite wait, pshermes abandons that Top-level YOLO ON/OFF transition attempt instead of waiting indefinitely. It does not kill, rerun, or automatically cancel the native tool invocation; the previous effective execution profile remains authoritative. This limits unnecessary work-admission blockage while respecting the safe-boundary commitment (ADR-0105).

If some runner permission settings had already changed before the timeout, pshermes attempts the verified rollback required by ADR-0102 before again admitting work. A failed rollback retains an explicit inconsistent/recovery-required state with admission blocked. A cancelled attempt must not be misreported as globally active; if the request to enable or disable the persistent mode has not actually completed, the UI must distinguish requested intent, effective profile, and the failed attempt. Exact timeout, when to persist a changed user preference, retries initiated by the user, and long-running runner tool behavior remain open.
