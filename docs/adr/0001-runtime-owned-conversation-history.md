---
status: accepted
---

# Runtime-owned canonical conversation history

Each agent runtime remains the authority for the history of sessions it owns. The pshermes Control Plane retains a cross-runtime session index and may provide a UI-facing representation, but it is not the canonical conversation store. We chose this over a centralized canonical transcript because dsh, Pi, and Hermes have their own native session and resume mechanisms, and centralizing authority would force pshermes to replicate their semantics.

The UI projection format, persistence guarantees, and behavior when a runtime is offline are not decided by this ADR.
