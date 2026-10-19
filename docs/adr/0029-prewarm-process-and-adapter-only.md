---
status: accepted
---

# Prewarm runner processes and adapters without speculative model sessions

Prewarming prepares the selected local runner process and adapter connection, but does not initialize an agent conversation, provide prompt context to a model, or request inference merely because a delegation is predicted. This captures much of the startup-latency advantage at lower token cost and with fewer orphaned sessions, while leaving model/session startup until a real task is authorized.

Ready checks, reusable process pools, cleanup of abandoned adapters, and how to distinguish genuine work from speculative availability require further design.
