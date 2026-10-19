---
status: accepted
---

# Runtime-owned canonical conversation history

Each agent runtime remains the authority for the history of sessions it owns. The pshermes Control Plane retains a cross-runtime session index and may provide a UI-facing representation, but it is not the canonical conversation store. We chose this over a centralized canonical transcript because dsh, Pi, and Hermes have their own native session and resume mechanisms, and centralizing authority would force pshermes to replicate their semantics.

The cross-runtime UI can provide a unified, non-authoritative event projection (ADR-0113) without replacing any runtime's canonical conversation history. Session reconnection after pshermes restart is lazy (ADR-0115). A lazily reattached session requires canonical-history reconciliation before accepting another user turn (ADR-0119). Projection persistence guarantees and unavailable-runtime display remain separate concerns.

ADR-0128 permits bounded local persistence of a non-authoritative unified event projection while retaining Native History as the source of truth.
