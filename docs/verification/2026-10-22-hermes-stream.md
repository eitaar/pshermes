# Hermes streaming in dsh Chat (2026-10-22)

**Pass for the version-pinned PoC.** The real Hermes response grew in the native
dsh Chat before completion, settled once, and remained readable after restarting
the verification Host/backend. dsh itself was not patched.

## Implementation

`packages/pshermes-hermes-adapter/src/index.js` now maps Hermes `message.delta`
text to transient `agent/assistant-stream` frames. It opens the durable turn on
the first nonempty delta (or on a completion-only response), publishes dense
chunk indexes and process-local revisions, and appends one `assistant/message`
with the matching timed stream before its committed end frame. Final text from
`message.complete` is authoritative; an empty completion falls back to the
collected deltas. No saved surface nodes are replaced.

A partial failure preserves visible text as an interrupted assistant message and
closes the turn with an error. Submit failure before any text leaves no turn.
Concurrent submissions are refused. Listener/timer cleanup ignores late events.
The gateway preserves the event envelope's native session identity so other
Hermes sessions, including child sessions, cannot finish or contaminate this
reply. Socket loss notifies a waiting turn even after submit acknowledgement.

## Real browser check

Dedicated session: `session-pshermes-hermes-stream`. The prompt requested eight
Japanese sentences describing a spring walk, with no tools. A MutationObserver
observed **22** distinct rendered text states in approximately **1.8 seconds**:

- First: `春の朝、柔らかな`
- Next: `春の朝、柔らかな日差しが木`
- Final: 293 characters, ending `全てのものが、春の訪れを静かで優しく告げていた。`

There was exactly one final reply paragraph. After restarting only the
verification Host and its owned backend, the same 293-character reply appeared
exactly once again. No browser errors were reported. The sidebar fixture
reported `agentAvailable:false`. No native dsh model request was used for this
Hermes-owned session. The composer's model label is not proof of Hermes' model.

The prior PoC Host's owned Hermes backend initially prevented the readiness
handshake: a new `hermes serve` exited with code 0 without a readiness sentinel
because a backend was already running. Only that previous PoC's verified process
tree was stopped; no global `hermes --stop` was called and no session was deleted.
This startup/attach limitation is unchanged by the streaming patch.

## Checks

The combined adapter/gateway/echo/session/router suite passes **35/35** tests:

```powershell
node --test packages/pshermes-hermes-adapter/test/*.test.js packages/pshermes-poc-echo/test/*.test.js packages/pshermes-session/test/*.test.js packages/pshermes-prompt-router/test/*.test.js
```

Coverage includes incremental publication before durable settlement, authoritative
final text, completion-only/fallback responses, partial failure, native-session
filtering, concurrent refusal, teardown, timeout, rejected final append, gateway
disconnection and listener disposal. Syntax checks and `git diff --check` pass.
Active LSP probes were largely inconclusive (timeouts). Auxiliary checks flagged
the pre-existing `spawn(binary, ...)` call and a local settlement flag argument.
The executable comes from trusted local plugin configuration/environment, never
prompt text, and `spawn` does not use a shell; no new command-input path was added.
These checks do not constitute a clean editor/security scan.

## Reproduce

The existing `pshermes-poc` profile's local Hermes adapter package was refreshed.
For a separate test session using the current source directly:

```powershell
$env:PSHERMES_POC_CWD = (Get-Location).Path
dsh --profile pshermes-poc --patch "$PWD/packages/pshermes-hermes-adapter/fixtures/stream-layer.yml" --no-open --host 127.0.0.1 --port 0
```

Open the printed login URL privately. Select `Hermes streaming check: …` (or
`Untitled` before the first test), then send a text prompt. This is **real Hermes**,
not the dummy fixture: it uses the existing Hermes home/configuration and can
consume provider quota or run tools. The overlay disables the installed adapter
instance and loads the current source for only this dedicated session.
Do not run another PoC Host holding the same Hermes backend at the same time.

## Compatibility boundary and exclusions

This uses the dummy experiment's synthetic Agent event subject containing only
`id` and `session`, as required by the current Web follower implementation. It
does not register an Agent or drive the dsh loop. This remains an unsupported
agentless publication shortcut on dsh `0.2.1-rc.2`, not a general public streaming
API; replace it when a supported external-runtime/session publisher exists.
See [the dummy-stream report](2026-10-22-dummy-stream.md) for inspected primary
implementation references.

Tool/reasoning-event translation, native Stop-button wiring, automatic backend
reattachment, and Hermes conversation continuity across Host restarts were not
implemented or verified by this change. Restart testing proves the saved Chat
projection, not resumption of the previous Hermes native session.
