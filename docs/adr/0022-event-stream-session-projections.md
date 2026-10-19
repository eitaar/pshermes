---
status: accepted
---

# Use streamed runtime events for session projections and reconcile with native history

pshermes projects session views from available runtime event streams for responsive UI updates, then reconciles its projection against the owning runner's canonical history. Event-driven updates favor responsiveness over recurring full-snapshot polling but require adapters to handle differences in native events and interruptions. This does not transfer ownership of canonical session history to the Control Plane.

Event identity, ordering, replay, unsupported streaming capabilities, and reconciliation checkpoints are yet to be specified.
