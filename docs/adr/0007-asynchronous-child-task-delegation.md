---
status: accepted
---

# Delegated child tasks execute asynchronously and expose status

A target runtime runs delegated work as an independently tracked child task with an identifier, progress or status, and a final outcome delivered to the originating runtime. The parent runtime need not block its conversation while the child runs. This preserves conversational responsiveness and makes longer child work observable without merging the runtimes' agent loops.

Delivery guarantees, notification timing, cancellation, idempotency, retries, and interaction with changes to the parent session remain undecided.
