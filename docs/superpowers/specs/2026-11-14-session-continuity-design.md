# Session continuity across model changes and forks — design

Ticket: [#61](https://github.com/eitaar/pshermes/issues/61) (part of #58).
Owner decisions were made in conversation on 2026-11-14; this document records them.

## Intent

Today a pshermes conversation is pinned to one model and cannot be branched. Choosing
another model in an existing Pi/Hermes view calls `startHarness` and opens a *new*
conversation, which is ADR-0142's deliberate cost ("a different model starts a new
conversation"). Two things follow from removing that cost:

1. the owner can change the model of a running conversation without losing its native
   history, and
2. the owner can branch a conversation at a chosen point and continue both sides.

## Why

Conversations outlive model choice. A cheap model writes the plan, an expensive one
finishes it; a wrong turn should be re-asked without dragging the whole history — but
always inside the *same* native conversation, so the runtime still owns the canonical
history. The failure to avoid is a view that displays history its runtime does not have.

## Goals

- Change the model (and effort) of an existing Pi or Hermes conversation; the native
  session, its history and its identity survive, and the next turn runs the new model.
- Branch a Pi conversation at a completed-turn boundary; the source conversation is
  unchanged and both sides continue independently.
- Refuse loudly, inside the same conversation, whenever the switch or branch cannot be
  verified.

## Non-goals

- Cross-harness moves (a Pi conversation becoming a Hermes one).
- Model changes on native dsh conversations (dsh already owns that).
- Branching a Hermes conversation. Hermes does have `session.branch` /
  `session.branch_whole`, but it copies only visible user/assistant text into a new
  native session: no exact boundary, no tool calls, no reasoning. Owner decision:
  out of scope for this ticket. Hermes views refuse a branch attempt.
- Reworking the model picker's presentation; dsh's native picker stays.

## Anti-goals

- A view whose native session does not exist, or whose native history differs from what
  the view shows. If the native side cannot be verified, the operation fails.
- Silently falling back to "start a new conversation" for either operation.

## Constraints

- ADR-0142 must be revised (same-harness model change is now in scope) before the first
  slice ships. Its other consequence — the harness is an explicit choice, never inferred
  from a model — stays.
- dsh already provides both entry points and must be used as-is: `sessions.selectModel`
  → `agent.model.select(selection)` for a model change, and the session controller's
  `fork` (which seeds a new Session from an exact event prefix) for a branch.
- Capability differs per harness and is the reason the two stages are separate:

  | | live model switch | native branch |
  |---|---|---|
  | Pi | `set_model { provider, modelId }` | `fork(entryId)` — a real tree branch |
  | Hermes | `config.set { key: 'model', value, session_id }` | `session.branch` (copy-only, out of scope) |

  Pi is started with `--provider <our provider> --model <our model>`, so the adapter's
  own model identity is already Pi's identity.

## Approaches considered

**A. Two stages (chosen).** Stage 1 is the live model change on both harnesses; stage 2
is the Pi native branch. Each stage ships alone, and a broken boundary mapping in stage 2
cannot take the model switch down with it.

**B. One stage.** Same code, one review. Rejected: the branch changes the mapping schema
and process lifecycle, which is the riskiest part; keeping it separable is worth more
than one review round.

**C. dsh-side branch only.** Copy dsh's event prefix into a new Session and let it start
a fresh native conversation. Rejected: it produces exactly the anti-goal — a view showing
history its runtime never had.

## Stage 1 — live model change

### Contract

`POST /api/pshermes/<harness>/model`, JSON body
`{ sessionId, model, provider, reasoningEffort?, confirmExpensive? }`, modelled on the
existing `/reasoning` route. Responses: `200 { selected }`, `400` (ineligible model,
harness mismatch, malformed body), `404` (not an owned view), `409` (busy, or the
harness requires a confirmation), `503` (the native side could not be verified).

The adapter validates the target against the harness catalog it already publishes for
`/models` — a model the harness cannot run is a `400`, never a new conversation.

### Safe boundary

A model change applies only while the view is idle: no turn running, no pending queue
claim, no unknown-outcome state. Otherwise `409` (the client keeps the current model).
The switch is: verify native identity and history fingerprint → switch natively → read
the native state back and require the new identity → persist the view's `modelRoute` →
answer with the effective selection. Any failure after the native switch is reported as
`503`, and the view keeps running the *native* model that was actually observed.

### Per harness

- **Pi:** `set_model` then `get_state`; require the returned model/provider to be the
  requested pair. This mirrors `setReasoning`, including its verification order.
- **Hermes:** `config.set { key: 'model', session_id }`. The value must carry the
  provider, because Hermes derives `explicit_provider` from the value string. A
  `confirm_required` answer is a `409` carrying the harness's own message; retrying with
  `confirmExpensive: true` repeats the call with `confirm_expensive_model: true`.

### Client

The existing `sessions.selectModel` override stops calling `startHarness` for a different
model. Same model → `/reasoning` (unchanged). Different model → `/model`; on success the
composer shows the new selection, on failure it keeps the old one and shows the error.
The override must never create a session.

## Stage 2 — Pi native branch

### Contract

dsh's `fork` already creates the new Session and seeds it from the source's events. The
adapter's job is to make the *native* Pi side match: the new dsh session must be bound to
a Pi session forked at the same conversation point. A Hermes view answers `409`:
branching is unsupported for it.

### Boundary mapping

A dsh `atSeq` becomes a Pi `entryId` through a durable per-turn record, written when a
turn settles: `{ turn, leafEntryId }` (the Pi leaf entry after that turn). The mapping
table gains that per-turn list. A request without a recorded boundary — or a boundary
inside an unfinished turn — is refused rather than approximated.

### Mechanics

The source view must be idle. A short-lived side Pi process opens the source session,
forks at the recorded entry, and exits; the source's own process is never rebound to the
fork. The new dsh session's Pi runtime starts on the forked session file (Pi is already
startable with `--session <file>`, and the mapping already stores `sessionFile`). After
the fork, the source's history fingerprint must still match, and the fork must report its
own identity; either check failing leaves the source untouched and reports `503`.

## Testing decisions

- Test at the seams that already exist: the adapter's HTTP routes (fake ctx + fetch
  register, as in `conversations`/`reasoning` route tests), the runtime boundary (fake
  Pi RPC client and fake Hermes gateway, as in `pi.test.js` / `agent.test.js`), and the
  client override (fake `sessions.selectModel`, as in `client.test.js`).
- Good tests assert observable behaviour only: which native RPC was sent, what the
  durable mapping holds, what the route answered, and that no second session appeared.
- Required negatives, per stage: busy view, ineligible model, unknown-outcome view,
  unverifiable native state, and a fork request whose boundary is not recorded. Each
  must refuse and leave the mapping byte-identical.
- Real-WebUI verification is required before each stage is called done: Pi and Hermes
  model change (reload and idle Host restart keep the new model and the same native
  session), and for stage 2 a Pi branch where both sides run a turn afterwards.

## Out of scope

- Hermes branching (see non-goals).
- Model changes while a turn runs (a queued or deferred switch). Hermes can defer one;
  it stays unused so both harnesses behave the same.
- Forking across Harnesses or into a new workspace.
- Rewriting ADR-0142's harness-explicit rule.

## Left to the builder

- Where the per-turn `leafEntryId` record is captured in the Pi event stream, and how it
  is validated when restored.
- The exact confirmation copy for an expensive Hermes model, and whether the client
  surfaces it as a dialog or as an inline notice.
- Route naming for the branch refusal (or relying on dsh's own `fork` error surface).
