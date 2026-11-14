# Session continuity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Pi or Hermes conversation keeps its native session, history and identity when its model changes, and a Pi conversation can branch at a completed turn while the source stays untouched.

**Architecture:** Stage 1 adds an adapter route and a per-harness native switch that follows the existing `setReasoning` shape (verify history → switch → verify → persist the view). Stage 2 maps a dsh fork boundary to a Pi entry id through a durable per-turn record and forks inside a short-lived side Pi process. Each stage ships alone.

**Tech Stack:** Node ESM, `node --test`, dsh plugin routes (`ctx.connection.fetch.register`), Pi RPC (`set_model`, `get_entries`, `fork`), Hermes gateway (`config.set`, `config.get`).

**Spec:** `docs/superpowers/specs/2026-11-14-session-continuity-design.md`

## Global Constraints

- Never create a replacement session: no `startHarness`, no `session.create` on refusal.
- Apply a model change only while the view is idle and free of an unknown outcome; otherwise refuse.
- The native switch must be read back and verified before the view's route is persisted.
- Hermes branching is unsupported and must refuse explicitly.
- ADR-0142's harness-explicit rule stays; only its "a different model starts a new conversation" consequence is revised.

## Review Focus

- A model the harness cannot run must be a `400` before any native call.
- A busy or unknown-outcome view must refuse without touching the mapping.
- A failure after the native switch must report the *observed* native model, never the requested one.
- A Hermes `confirm_required` answer must not be treated as success.
- A fork boundary with no recorded Pi entry must refuse instead of approximating.

---

### Task 1: ADR revision

- [ ] Create `docs/adr/0143-a-model-may-change-inside-an-existing-conversation.md`: same-harness model change is in scope; the harness-explicit rule and the refusal-without-replacement rule stay; Pi branching is decided separately.
- [ ] Add a one-line pointer in ADR-0142 to 0143.
- [ ] Commit.

### Task 2: Pi live model switch

**Files:** `src/pi-runtime.js`, `test/pi.test.js`

**Interfaces:** `setModel({ model, provider, reasoningEffort })` → `{ model, provider, reasoningEffort }`, mirroring `setReasoning`.

- [ ] Failing tests: a different model is applied via `set_model` and persisted to the view; an ineligible pair is refused before `set_model`; a changed history refuses; a model whose effort is unavailable refuses.

```js
test('a live Pi model change is applied, verified and persisted on the view', ...)
test('Pi refuses a model change when the history no longer matches the mapping', ...)
```

- [ ] Run them and see them fail.
- [ ] Implement: refuse while running/recovery-required/pending; `start()`; verify state and history; `set_model { provider, modelId }`; `get_state` must report the requested model/provider; apply and confirm the effort against the new model's allowed levels; persist `modelRoute` on the view and in the config; re-fingerprint.
- [ ] Run the file, then `npm test`.
- [ ] Commit.

### Task 3: Hermes live model switch

**Files:** `src/runtime.js`, `test/agent.test.js`

**Interfaces:** the same `setModel` shape. Gateway value is `"<model> --provider <provider> --session"`; `config.get { key: 'model', session_id }` is the verification read.

- [ ] Failing tests on the fake gateway: applied and persisted; `confirm_required` surfaces as a refusal carrying the harness message; a provider mismatch after the switch is refused; a running view refuses.
- [ ] Run them and see them fail.
- [ ] Implement, mirroring `setReasoning`'s start/prepare/verify order.
- [ ] Run `npm test`.
- [ ] Commit.

### Task 4: Route and Agent wiring

**Files:** `src/conversations.js`, `src/index.js`, `src/agent.js`, `test/conversations.test.js` (or the existing route test file), `test/agent.test.js`

- [ ] Failing route tests: `200 { selected }`; `400` for an ineligible or ambiguous model and a malformed body; `404` for an unowned view; `409` for busy and for `confirm_required`; `503` for an unverified native side. Assert no session was created in any case.
- [ ] Implement `POST /api/pshermes/<harness>/model` with the `/reasoning` route's validation shape, an optional `confirmExpensive` flag, `setModel` passed from `index.js`, and `agent.setModel` exposed next to `setReasoning`.
- [ ] Run `npm test`.
- [ ] Commit.

### Task 5: Client override

**Files:** `src/client.js`, `test/client.test.js`

- [ ] Failing test: `sessions.selectModel` with a different model posts to `/model` and never calls `startHarness`; a failure keeps the current selection.
- [ ] Implement; same model keeps the `/reasoning` path.
- [ ] Run `npm test`.
- [ ] Commit, then open the PR for stage 1.

### Task 6 (stage 2): Pi native branch

Separate PR; blocked on stage 1 landing. Per-turn `leafEntryId` record, `atSeq` → entry mapping, side-process fork, source verification, Hermes refusal. Plan details are written with that branch.

## Out of Scope

- Hermes branching, cross-harness moves, deferred model switches while a turn runs.
- dsh's `selectModel` for native conversations.
