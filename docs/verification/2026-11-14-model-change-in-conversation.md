# A model changes inside the existing conversation (2026-11-14)

Real-WebUI verification of #61 stage 1 (PR #82). Owner profile `web`, installed tarball built
from the branch, the machine's own Hermes home, one managed ChatGPT credential.

Two pshermes views were created in a real workspace and switched through
`POST /api/pshermes/<harness>/model` — the route, not a script around it.

## Result

| Check | Pi | Hermes |
| --- | --- | --- |
| Create the view | `201`, `gpt-6-luna/high` | `201`, `gpt-6-sol/high` |
| `POST /model` | `200` `{"selected":{"model":"gpt-6.1-sol","provider":"openai","reasoningEffort":"high"}}` | `200` `{"selected":{"model":"gpt-6.1-sol","provider":"custom:openai","reasoningEffort":"low"}}` |
| `GET /settings` right after | `ready`, `model: gpt-6.1-sol`, `high` | `ready`, `model: gpt-6.1-sol`, `low` |
| A real turn on the switched model | answered exactly `PI-SWITCH-OK`; footer `Pi RPC · 権限はPi側の設定に従います` / `gpt-6.1-sol` / `High` | answered exactly `HERMES-SWITCH-OK`; footer `モデル: gpt-6.1-sol`, `承認: smart · Hermes` / `Low` |
| After a page reload | `gpt-6.1-sol/high/ready` | `gpt-6.1-sol/low/ready` |
| After an idle Host restart | `gpt-6.1-sol/high` (durable view) | `gpt-6.1-sol/low` (durable view) |

## Native evidence

The switched Pi conversation is **one native session**, not a replacement. Its transcript
holds a real model change followed by the turn that ran on the new model:

```text
model_change      provider openai  modelId gpt-6-luna    (view creation)
thinking_level_change            thinkingLevel high
model_change      provider openai  modelId gpt-6.1-sol   (the switch)
message user      "Reply with exactly PI-SWITCH-OK and nothing else."
message assistant "PI-SWITCH-OK"
```

The durable mapping kept the same native identity across the switch and the restart:

```text
pi       sessions[<view>] = { storedId: 3cc93682-…, pending: false, sessionFile: …13-47-27-334Z_3cc93682-….jsonl }
pi       views[<view>]    = { modelRoute: { model: gpt-6.1-sol, provider: openai, reasoningEffort: high } }
hermes   sessions[<view>] = { storedId: 20261114_134925_cf5743, pending: false }
hermes   views[<view>]    = { modelRoute: { model: gpt-6.1-sol, provider: custom:openai, reasoningEffort: low } }
```

`storedId` was never re-created, so neither harness opened a replacement conversation.

## What this run needed

- The Host must be started through `pshermes … --stopped`, which publishes the projection
  before dsh boots. Booting dsh directly against a profile whose projection has not been
  published refuses to activate the adapter (`native files differ from preflight`) — that is
  the intended guard, not a defect.
- Killed Hosts leave the startup lock's directory behind; the next start reclaims it because
  the holder PID is gone. A start that races the grace window needs one retry.

## Not verified here

- The composer's own model menu was not used for the switch in this run: the route was driven
  directly, and the client override that calls it is covered by `test/client.test.js`
  (a different model posts to `/model`, a refusal keeps the view and starts nothing).
- The expensive-model confirmation path (`409 confirmRequired`) needs a model whose price
  Hermes flags; the configured models here never trigger it.
- Stage 2 (branching) is not implemented.
