---
status: accepted
---

# Recover ambiguous deferred input delivery only with native correlation proof

If the Control Plane crashes when a deferred user input might already have been dispatched, pshermes may automatically recover the **delivery state** if a trustworthy native message/turn identifier or acknowledgement uniquely proves delivery to the intended native session. This does not authorize re-sending the message, running a tool or creating a duplicate native turn.

Without verified correlation, the state remains **Unknown** for user inspection. Matching message text is not sufficient to prove delivery. Durable unsent editable drafts (ADRs 0123 and 0125) remain distinct from potentially dispatched inputs; Native History is authoritative (ADR-0001), and session rebinding remains explicitly confirmed (ADR-0015). Per-harness correlation support and crash-safe dispatch state remain open.
