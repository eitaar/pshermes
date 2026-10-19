---
status: accepted
---

# Execute native runner adapters as modules within the local Control Plane

The pshermes Control Plane executes the Pi, Hermes, and dsh Adapter implementations inside its own local process rather than requiring a dedicated operating-system process for every adapter. This keeps module-level coordination, typed calls, and packaging straightforward at the cost of a wider Control Plane fault domain. The underlying agent runtimes remain distinct and retain their own native agent loops and process lifetimes. For the initial pshermes implementation, an embedded Pi Adapter controls a separate Pi process over native Pi RPC; Hermes uses its TUI Gateway JSON-RPC interface; and dsh integrates with internal services rather than an external agent-connection protocol (ADR-0064). This does not move the runners' native agent loops inside the Adapter.

Adapter exception containment, abort signals, protocol framing, and isolation for an adapter that misbehaves or blocks the event loop remain separate implementation decisions.
