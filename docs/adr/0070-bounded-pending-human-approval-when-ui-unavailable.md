---
status: accepted
---

# Keep unresolved human approvals pending for a bounded interval when the UI is absent

When a native tool's central decision is to request human approval but the pshermes UI is unavailable, pshermes holds the request as a bounded pending approval rather than immediately rejecting it. The intercepted execution must remain paused; if no valid human decision arrives before the deadline, the call is denied. This helps autonomous sessions survive short periods of UI absence, at the cost of suspended runner capacity and additional expiration/race handling.

This rule applies only if the Central Approval Coordinator is operational and an enforceable Native Approval Bridge can keep the call gated. If the coordinator or interception itself is unavailable, ADR-0069's fail-closed rule applies; pending status does not mean a native tool may run on its own.

Hermes YOLO was requested as an exception to human waiting: treat verified per-session YOLO state as a signal for automatic permission where the central policy is otherwise eligible to grant it. Neither YOLO nor UI absence may override an explicit deny, expired/mismatched grant, or a missing/broken approval gate. Native YOLO behavior may suppress Hermes' own approval requests, so the effective interception path must be validated across pinned Hermes versions before this experience can be promised. Pending approvals are invalidated when the Control Plane restarts (ADR-0075); this bounded wait applies only while the same approval coordinator instance remains active. With Hermes YOLO enabled, only a central policy rule explicitly marked YOLO-eligible can resolve its own Ask decision automatically; protected-resource Ask remains human-gated (ADR-0091). Exact deadline, UI reconnect, per-call correlation, and native interception gaps remain open.
