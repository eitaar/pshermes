---
status: accepted
---

# Invalidate all outstanding central approval requests on Control Plane restart

If pshermes' Control Plane restarts, every pre-restart Pending Approval is invalidated rather than restored as a live authorization. Previous approval UI controls and tokens must not be accepted after restart, even if their ordinary deadline has not passed. A still-running native tool gate must receive a deny/cancel decision when reachable; if it cannot be reached, pshermes does not presume the call was prevented or completed, and must not automatically repeat uncertain work. The native runner may initiate a new, independently correlated approval request when it safely retries its own proposed action.

This chooses an uncomplicated failure boundary over recovering native pending approval identities, at the expense of interruption to delegated work. During an uninterrupted coordinator lifetime, the bounded pending wait from ADR-0070 still applies. Approval audit and event streams may record a prior request as invalidated without treating it as an approved action. Previously issued reusable session grants also expire at the Control Plane restart boundary (ADR-0094), but are distinct from pending requests. Precise reconciliation after native disconnection remains open.
