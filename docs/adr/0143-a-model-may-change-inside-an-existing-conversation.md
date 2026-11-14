---
status: accepted
---

# A model may change inside an existing conversation

Revises one consequence of ADR-0142; the rest of that ADR stands.

ADR-0142 removed the model-to-harness routing table and, with it, the ability to pick a
different model inside an existing conversation: "a different model starts a new
conversation." That cost is no longer worth paying. The harness choice and the model
choice are separate decisions, and a conversation outlives the model that started it.

`POST /api/pshermes/<harness>/model` changes the model of an owned view in place. The
route validates the target against the same harness catalog `/models` publishes, applies
it only while the view is idle and free of an unknown outcome, reads the native state
back, and persists the view's route only after that read confirms it. A refusal never
creates a replacement session: the view keeps its native session, its history and its
previous model.

What ADR-0142 still decides:

- The harness is an explicit choice. A model never implies a harness, and no harness is
  inferred from model order.
- Each harness offers exactly the models and reasoning levels its entries declare.
- dsh's native model picker is used unchanged; the adapter supplies the eligibility and
  the switch, not a new picker.

Per harness, the switch is the runtime's own operation: Pi's `set_model`, and Hermes'
session-scoped `config.set { key: 'model' }`. Hermes may answer `confirm_required` for an
expensive model; that answer is a refusal until the owner confirms, not a success.

Branching a conversation is decided separately (see #61 stage 2). Nothing here promises
that a Hermes conversation can branch, and nothing here changes the rule that a view must
never show history its runtime does not have.
