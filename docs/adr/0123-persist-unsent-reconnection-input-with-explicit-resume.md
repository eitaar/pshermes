---
status: accepted
---

# Persist user input waiting for session reconciliation without automatic replay

If the user submits a message while a lazily reconnected native conversation's identity and canonical history are still being verified, pshermes durably stores the message as **unsent deferred input**. Should the Control Plane crash or restart during that wait, the user's text is preserved instead of silently disappearing, but it is not automatically sent merely because pshermes comes back online.

After restart, pshermes must revalidate the exact native session mapping and reconcile its canonical history (ADR-0119); the user then explicitly chooses to resume sending the pending message. This defends against wrong-session dispatch and duplicated side effects. A persisted pending message is not a native conversation turn, an inferred child task or an authorization to auto-retry. pshermes must track whether dispatch had begun and never blindly resend an ambiguous in-flight submission.

Stable pending-input identifiers, edit/delete options, retention, crash-safe status changes, multi-client races and recovering uncertain dispatched-vs-unsent states remain undecided.
