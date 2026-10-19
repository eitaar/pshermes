---
status: accepted
---

# Allow a human to edit or delete deferred durable input before it is sent

A user-authored message durably retained during lazy native session reconnection may be revised or deleted by that user as long as no verified native dispatch has begun. The retained message is an editable pending draft, not an immutable queued command. This favors usable recovery from stale or mistyped inputs at the cost of versioned mutation and multi-client coordination.

The message's pending identity and revision must be tracked so that pressing resume refers to the latest explicitly reviewed content, and edit/delete cannot race with the transition to native dispatch. After a Control Plane restart, pshermes must still revalidate native session identity/history and require explicit user resumption (ADRs 0119 and 0123). An input whose prior dispatch status is uncertain must not be treated as an editable *unsent* draft or blindly retransmitted until the ambiguity is resolved.

The exact draft revision protocol, multi-client editing conflicts, expiration, provenance of edited text and user controls for ambiguous dispatch remain open.
