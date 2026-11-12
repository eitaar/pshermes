---
status: superseded
superseded-by: 0142
---

# Use an explicit model–harness lookup table as routing authority

pshermes uses a configured lookup table to determine the intended harness for a model or task role (for example, an implementation model mapped to Pi). A predictor uses this mapping to select a compatible prewarm target rather than independently inventing a runtime. An explicit table is predictable and preserves user intentions even when multiple runners support related functionality, at the cost of maintaining entries for newly available models.

Table changes apply to new originating sessions, not delegations within a session already pinned to its mapping (ADR-0059). An unmapped model does not trigger speculative prewarming (ADR-0035).

The first interactive implementation uses `modelRoutes` in the owner plugin's
configuration: an exact model ID maps to `{ harness: 'dsh' | 'hermes', provider }`.
The WebUI offers **pshermes** as the primary model-driven mode; dsh and Hermes
remain explicit manual choices, not the product's organizing principle. A client
submits only the selected model, optional native reasoning effort and workspace,
never a harness, native session ID or directory. The existing **dsh composer
model selector** (and its `/model` UI) is reused; pshermes changes its per-session
model-directory data/action path, not the selector component. The brand menu
starts a pshermes conversation using the native default model only when that
model has an explicit table entry; it does not contain a second model picker. Missing mappings are refused, not inferred from a model
name, provider catalog or current runtime default.

Selecting a model creates a fresh conversation. Hermes views persist the
selected per-session model/provider route in the Session Index, independently
of later table changes; dsh records the native selection and subsequent request
headers in its own log. The pshermes wordmark identifies the routing mode while
the native owner remains dsh or Hermes. A model choice never transfers existing
history or rebinds an established session. Model aliases, cross-runtime history
migration, Pi chat routing and delegation-wide table snapshots remain separate
work; this slice does not claim ADR-0059's future delegation machinery is built.

An effort-only adjustment is a session setting, not a new routing decision.
It keeps the current conversation and history. dsh uses its native selection
operation; Hermes uses session-scoped native reasoning controls, verifies the
reported value and records the session override in the existing index. Hermes
routes may explicitly declare `reasoningEfforts` for the exact provider/model;
unknown capability is not replaced by an invented universal effort ladder.
Global Hermes configuration and approval policy are not changed by the picker.
