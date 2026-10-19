---
status: accepted
---

# Verify native session history and identity before accepting new input after lazy reconnection

When a native Pi, Hermes, or dsh conversation is accessed after lazy reconnection, pshermes must validate the mapped native session and reconcile its cached view to the runtime-owned canonical history before dispatching a fresh user turn to that session. A native process being alive or protocol-ready alone is insufficient. This prioritizes avoiding wrong-session messages and stale context over instantaneous first-send responsiveness.

While validation or reconciliation is pending, the attempted input is held without dispatch; failure leaves the session in a stale/read-only or recovery-required state, with no silent submission to an unverified native conversation. A missing/changed native session identity requires explicit user-confirmed rebinding under ADR-0015. History gaps remain explicitly visible under ADR-0016; cached content must not be spliced into canonical history. Reconnection must not replay tool calls or child executions (ADRs 0115 and 0011).

Deferred unsent user input is saved durably through a Control Plane crash and is not automatically dispatched on restart; it requires subsequent reconciliation and an explicit user resume action (ADR-0123). While still durably unsent, input can be edited or deleted prior to verified dispatch (ADR-0125). Sufficient reconciliation, timeout, concurrent edit/dispatch semantics, and unavailable-history handling remain open.

ADR-0130 allows an uncertain submitted message to be marked delivered only with trustworthy native message correlation; no blind resend or speculative session rebinding is allowed.
