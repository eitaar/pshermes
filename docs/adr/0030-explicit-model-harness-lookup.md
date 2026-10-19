---
status: accepted
---

# Use an explicit model–harness lookup table as routing authority

pshermes uses a configured lookup table to determine the intended harness for a model or task role (for example, an implementation model mapped to Pi). A predictor uses this mapping to select a compatible prewarm target rather than independently inventing a runtime. An explicit table is predictable and preserves user intentions even when multiple runners support related functionality, at the cost of maintaining entries for newly available models.

Table changes apply to new originating sessions, not delegations within a session already pinned to its mapping (ADR-0059). Table location, schema, precedence against explicit user override, and handling aliases remain open; an unmapped model does not trigger speculative prewarming (ADR-0035).
