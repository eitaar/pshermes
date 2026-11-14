---
status: accepted
---

# Choose the harness explicitly; the registry decides which models it carries

Supersedes ADR-0030.

`modelRoutes` mapped one API model id to one harness, and later to a list of per-harness routes. Its
only remaining job was to decide which harness a model choice starts on — every other input already
exists in the registry:

- `models.<id>.native.<harness>` decides whether a model is eligible on that harness at all;
- `defaults.<harness>` names the model a new conversation starts on;
- `models.<id>.native.<harness>.reasoning` names the reasoning levels the harness accepts.

Keeping a third table that repeats those facts produced real cost: with one model offered on several
harnesses of the same provider, the picker had to qualify group ids (`openai#pi`), reason about
native dsh identities, and carry the harness through a client that only reports provider and model.
That complexity is gone with the table.

Consequences:

- The harness is an explicit choice (brand menu, or `POST /api/pshermes/<harness>/sessions`). A model
  no longer implies a harness, and no default harness is inferred from model order.
- Each harness offers exactly the models and reasoning levels its entries declare, and refuses the
  rest with 400. Shared authentication and the shared model inventory are unchanged: every harness
  projects from the same `models.yml` and the same managed ChatGPT credential.
- `installConversations` receives the harness catalog and the default model instead of reading a
  routing table; the adapters' own model picker override (`modelDirectories`) is deleted, so dsh's
  native picker is used unchanged.
- Choosing a model inside an existing Hermes or Pi conversation is out of scope: a different model
  starts a new conversation. This is the cost of the removal, and it removes the "pick a model, land
  on the right harness" shortcut with it.

Revised by ADR-0143: a different model may now change an existing conversation in place. The
harness-explicit rule and the per-harness eligibility above are unchanged.
