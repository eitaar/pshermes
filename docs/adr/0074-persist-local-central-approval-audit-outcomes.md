---
status: accepted
---

# Persist a local audit trail of approval requests and outcomes

pshermes persists central tool approval decisions and the relevant decision provenance to a local approval audit log rather than retaining them only as session-temporary UI state. This supports tracing automatic, human, and denied decisions across pshermes restarts, at the cost of durable sensitive metadata and storage management.

Audit records should identify the request, originating runtime/session/task, decision type, policy or grant identifier, decision outcome, and time while minimizing and redacting tool arguments, secrets, and unrelated personal data. Logging must not make a failed, unknown, or expired approval count as authorized. The audit record does not replace native canonical conversation history, event projections, or user-grant state.

Audit records are historical evidence and cannot reconstruct revoked or pre-restart approval grants (ADR-0094). In Top-level YOLO, central per-tool approvals are bypassed (ADR-0097), so the audit must not invent decisions that were never requested; whether to log global mode transitions and native tool activity is separately designable. Audit write failure does not itself halt otherwise enforceable tool decisions: pshermes enters a clearly signaled degraded audit mode while retaining central approval checks (ADR-0078). Such decisions are not represented as durably audited. After a write failure, storage recovery produces an explicit audit gap marker instead of fabricated backfilled entries (ADR-0087). Storage engine, retention duration, permissions, log bounds, exact gap boundaries and correlation between retries and native executions remain open.
