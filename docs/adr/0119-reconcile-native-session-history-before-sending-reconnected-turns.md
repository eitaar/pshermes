---
status: accepted
---

# Verify native session history and identity before accepting new input after lazy reconnection

When a native Pi, Hermes, or dsh conversation is accessed after lazy reconnection, pshermes must validate the mapped native session and reconcile its cached view to the runtime-owned canonical history before dispatching a fresh user turn to that session. A native process being alive or protocol-ready alone is insufficient. This prioritizes avoiding wrong-session messages and stale context over instantaneous first-send responsiveness.

While validation or reconciliation is pending, the attempted input is held without dispatch; failure leaves the session in a stale/read-only or recovery-required state, with no silent submission to an unverified native conversation. A missing/changed native session identity requires explicit user-confirmed rebinding under ADR-0015. History gaps remain explicitly visible under ADR-0016; cached content must not be spliced into canonical history. Reconnection must not replay tool calls or child executions (ADRs 0115 and 0011).

Definition of sufficient reconciliation (full versus incremental verified checkpoint), timeout, submit-queue persistence/cancellation and actions available when history APIs are unavailable remain open.
