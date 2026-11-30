# Durable queued messages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the external Agent's next-turn queue the dsh inbox projection, so the client queue dock renders and mutates it, pending input survives reconnect and Host restart, and a claimed item is never dispatched twice.

**Architecture:** The adapter keeps `queued = []` in `agent.js`, which nothing outside the adapter can see or persist. Replace it with a small durable inbox that follows dsh's own contract: reads fold `agent/inbox/spliced` through the registered `inbox` projection, writes append one `agent/inbox/spliced` event. Dispatch claims (removes without `outcome: 'canceled'`) before handing the message to the native runtime, so a crash between claim and native acknowledgement leaves the item delivered-or-unknown, never pending again.

**Tech Stack:** Node ESM, `node --test`, dsh Host modules (`@deepseek-ai/dsh-agent`, `@deepseek-ai/dsh-session-projection`).

**Spec:** GitHub issue #60 (spec comment `6848163376`), acceptance criteria 2–4.

## Global Constraints

- Reuse dsh's existing event type `agent/inbox/spliced` and the projection key `inbox`. Register no projection, define no new event type.
- `nextStep` stays empty: external turns have no step boundary.
- An item handed to the native runtime is removed from pending *before* `runtime.submit` is called.
- A claimed item is never re-dispatched, on this Host or after a restart.
- `replace`/`remove` on an item that is no longer pending throw, so a race fails visibly instead of silently dropping input (AC#2).
- Hermes steering stays gated by `display.busy_input_mode`; this plan does not change that.

## Review Focus

- Host restart with a turn mid-flight: the runtime refuses input (`recovery required`). A restored queue item must stay pending and surface one error, not loop or vanish.
- Two dispatch triggers racing (`followup`, queue drain, restored-queue wake): the second claim must find nothing.
- An item removed by Stop or by the user must carry `outcome: 'canceled'`; a claimed item must not, or the client reports a user cancellation.
- `replace` must keep the item's identity (`id`, `source.rpcId`) and change only content.
- A queue that survives a restart must not be re-sent after the user already steered or removed it before the restart.

---

### Task 1: Durable next-turn inbox

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/inbox.js`
- Test: `packages/pshermes-hermes-adapter/test/inbox.test.js`

**Interfaces:**
- Consumes: `session.append(type, data)` (dsh Session), and `read()` returning the current `next-turn` array.
- Produces: `createInbox({ session, read, label })` returning
  - `get nextTurn(): readonly UserMessage[]`, `get nextStep(): readonly []`
  - `append(target, message)`, `prepend(target, message)`
  - `replace(id, message): void` (throws `${label} Agent has no queued message ${id}`)
  - `remove(id): void` (throws the same)
  - `splice(target, start, deleteCount, inserted): UserMessage[]` (user cancellation, writes `outcome: 'canceled'`)
  - `clear()` — `splice('next-turn', 0, nextTurn.length, [])`
  - `claim(): UserMessage | undefined` — removes index 0 durably with no `outcome`
  - Uniqueness: inserting an id already pending throws `message "<id>" is already pending`

- [ ] **Step 1: Write the failing test** in `test/inbox.test.js`

```js
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInbox } from '../src/inbox.js'

const message = text => ({ id: 'm-' + text, role: 'user', source: { kind: 'user', rpcId: 'rpc-' + text }, content: [{ type: 'text', text }] })

// Independent copy of dsh's inbox projection fold: the test asserts the event stream, not our reader.
function durable() {
  const events = []
  const state = { 'next-turn': [], 'next-step': [] }
  const read = () => state['next-turn']
  const session = { append(type, data) {
    assert.equal(type, 'agent/inbox/spliced')
    events.push(structuredClone(data))
    const list = state[data.target]
    state[data.target] = list.toSpliced(data.start, data.removedCount ?? 0, ...data.inserted)
    return { data }
  } }
  return { session, read, state, events }
}

test('appending a queued message is one durable splice the projection can fold', () => { ... })
test('a claim removes the head without an outcome, and a user removal records canceled', () => { ... })
test('replacing keeps identity and refuses an item that is no longer pending', () => { ... })
test('a duplicate id is refused before any event is written', () => { ... })
```

Each test asserts the emitted `agent/inbox/spliced` payloads and the folded `next-turn`.

- [ ] **Step 2: Run it to see it fail** — `node --test test/inbox.test.js` → `Cannot find module .../src/inbox.js`

- [ ] **Step 3: Implement `createInbox` in `src/inbox.js`**

Normalize `start`/`removedCount` exactly as dsh does (trunc, negative start from the end, clamp), build `{ target, start, removedCount?, inserted, outcome? }`, append, return the removed items. `claim()` is `mutate('next-turn', 0, 1, [], false)`.

- [ ] **Step 4: Run it to see it pass** — `node --test test/inbox.test.js`

- [ ] **Step 5: Commit** — `git commit -m "feat(pshermes-hermes-adapter): a durable next-turn inbox over dsh splices"`

### Task 2: The Agent queues through the inbox projection

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/agent.js`
- Test: `packages/pshermes-hermes-adapter/test/agent.test.js`

**Interfaces:**
- Consumes: `createInbox` from Task 1, `ctx.sessionProjections.snapshot(session, ['inbox']).values.inbox?.['next-turn'] ?? []`.
- Produces: `agent.inbox` is the Task 1 inbox (dsh `Inbox` contract shape, `append(target, message)`); `followup` appends `'next-turn'`; `dispatchNext` claims.

- [ ] **Step 1: Extend the fake Host in `test/agent.test.js`** with a `sessionProjections` that folds `agent/inbox/spliced` into `{'next-turn': [], 'next-step': []}` and serves `snapshot()`. Existing queue tests keep their assertions; update the two `inbox` calls to the contract signature.

- [ ] **Step 2: Write the failing tests**

```js
test('a queued message is a durable inbox splice the Host can fold', ...)      // events contain one 'agent/inbox/spliced' with the message id
test('a dispatched message is claimed before the runtime sees it', ...)        // claim event precedes prompt.submit; the item is gone from nextTurn
test('a remounted Agent restores the queue from the projection and dispatches it once', ...) // dispose, mount again on the same session, exactly one prompt.submit total for that id
test('Stop keeps the queued items', ...)                                        // cancel() leaves nextTurn intact
test('a queue restored while the runtime needs recovery stays pending and reports one error', ...)
```

- [ ] **Step 3: Run them to see them fail** — `node --test test/agent.test.js`

- [ ] **Step 4: Replace `queued` in `src/agent.js`**

`const inbox = createInbox({ session, read: () => ctx.sessionProjections?.snapshot(session, ['inbox']).values.inbox?.['next-turn'] ?? [], label })`.
`queued.length` → `inbox.nextTurn.length`; `queued.shift()` → `inbox.claim()`; `agent.inbox` → `inbox`; `followup`/`send` append `'next-turn'`; mount dispatches a restored head when the agent is idle.

- [ ] **Step 5: Run the suite** — `node --test test/agent.test.js test/inbox.test.js` and then the package suite `npm test`

- [ ] **Step 6: Commit** — `git commit -m "feat(pshermes-hermes-adapter): queue through the inbox projection"`

### Task 3: Browser verification on both harnesses

**Files:**
- Create: `docs/verification/2026-11-14-queue-inbox.md`

- [ ] **Step 1:** Open the installed WebUI (project skill `open-installed-pshermes-webui`).
- [ ] **Step 2:** Pi: start a long turn, send a follow-up, confirm the queue row appears, edit it, remove a second one, steer one, Stop with a row pending, then restart the Host and reopen the view.
- [ ] **Step 3:** Hermes: the same queue rows and mutations, plus the `busy_input_mode` refusal for steering.
- [ ] **Step 4:** Assert native message counts in the native history, not just the UI.
- [ ] **Step 5:** Record what passed and what stayed unknown, then commit the doc.

## Out of Scope

- Reordering queued messages: dsh's `updateQueue` exposes `edit`/`remove`/`steer` only, so there is no client action to map. Needs an upstream change first.
- Goal and scheduled delivery (#68).
- Cross-harness delegation.
