# Dummy streaming in the existing dsh Chat (2026-10-22)

**Pass, diagnostic only.** On installed dsh `0.2.1-rc.2`, an agentless test
session rendered six successive text prefixes through `agent/assistant-stream`.
No Hermes backend, LLM request, replacement Chat, or dsh source patch was used
by this fixture. The previously running PoC Host was left alone.

## What changed

- `packages/pshermes-poc-echo/fixtures/stream.mjs`: opt-in synthetic stream.
- `packages/pshermes-poc-echo/fixtures/stream-layer.yml`: disables the Hermes
  adapter for this launch and points the session owner at the dedicated
  `session-pshermes-stream-probe`. The existing sidebar fixture supplies one
  blocked display turn, because blank agentless sessions are hidden.
- `packages/pshermes-poc-echo/test/stream.test.js`: ordering, incremental
  publication before settlement, one final durable reply, repeated turns,
  cancellation/teardown, concurrency refusal, and session isolation.

The fixture sends start → indexed timed chunks → end. On success it appends
one `assistant/message` containing the same timed stream **before** publishing
its committed end frame. It never replaces a saved assistant node.

## Browser evidence

A MutationObserver recorded actual rendered Chat text, not injected DOM text:

| Relative time | Visible text |
| --- | --- |
| 0 ms | `Dummy stream (no LLM):` |
| 324 ms | `Dummy stream (no LLM): one` |
| 1027 ms | `Dummy stream (no LLM): one two` |
| 1741 ms | `Dummy stream (no LLM): one two three` |
| 2436 ms | `Dummy stream (no LLM): one two three four` |
| 3148 ms | `Dummy stream (no LLM): one two three four done.` |

There was exactly one final reply paragraph. After stopping and relaunching
only the diagnostic Host, opening the same session displayed that reply
exactly once again. No browser errors were reported. The sidebar probe
reported `agentAvailable:false`. The combined echo/session/router/Hermes
adapter suite passed **24/24** tests.

## Important boundary

This is **not proof of a supported agentless streaming API**. The event contract
requires an `Agent`; the fixture deliberately supplies a synthetic event subject
with only `id` and `session`. Current Web followers read `agent.session.id` and
`agent.session.seq`, so that diagnostic subject is sufficient on this build.
It is never registered as a native Agent and does not run an agent loop.
Do not ship this shortcut as a production adapter: other listeners or future
versions can require the full Agent contract or scoped dispatch semantics.

The earlier failed surface-replacement experiment only ruled out that update
strategy. It did **not** establish that dsh Chat cannot stream. This experiment
shows that the existing transient frame path renders the required output;
a supported external-runtime publication boundary still needs investigation.
Hermes-to-frame translation was intentionally not changed or verified here.

## Reproduce

With the existing `pshermes-poc` profile and its session/router packages installed:

```powershell
node --test packages/pshermes-poc-echo/test/*.test.js
$env:PSHERMES_POC_CWD = (Get-Location).Path
dsh --profile pshermes-poc --patch "$PWD/packages/pshermes-poc-echo/fixtures/stream-layer.yml" --no-open --host 127.0.0.1 --port 0
```

Open the printed local URL privately. Select the diagnostic session (`Untitled`
before its first send, `dummy streaming check` after the recorded run) and submit
any nonblank text. Watch the six prefixes arrive about 700 ms apart. Input is
only recorded as synthetic test input; no model is invoked. Omit the overlay to
return to the unchanged Hermes profile. This launch still shares the normal dsh
storage home; only the diagnostic session is written.

## Primary implementation references

Inspected in the installed `@deepseek-ai` package tree:

- `dsh-agent/lib/types/runtime-types.d.ts`: `AssistantStreamFrame` and the
  Agent-subject contract for `agent/assistant-stream`.
- `dsh-agent-loop/lib/index.js`: `AssistantStreamAttempt`, including settlement
  before the committed end frame.
- `dsh-api-session-controller/lib/types/history.js`: global stream listeners,
  Session identity/cursor lookup, and the reconnect baseline.
- `dsh-api-session-controller/lib/types/assistant-stream.js`: revision/index
  folding and detached baseline snapshots.
- `dsh-llm/lib/types/assistant-stream.js`: timed raw record validation.
