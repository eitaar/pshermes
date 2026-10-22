# Registered Hermes Agent coexisting with native dsh (2026-10-22)

**Bounded experiment passed on dsh `0.2.1-rc.2`.** One Hermes-backed Agent and
an ordinary native dsh Agent both answered real prompts in the same Host.
The standard composer was used with `pshermes-prompt-router` disabled. Neither
the native Agent factory nor dsh source was replaced.

This is an explicitly requested experiment, **not** an adoption or amendment of
ADR-0133/#2's current agentless integration decision.

## Scope and files

- `packages/pshermes-hermes-adapter/fixtures/agent-probe.mjs`: experiment-only
  Agent handle, a real Host scope, `agentEvents` dispatch, and ordered
  `ctx.agents.enter/announce` publication and teardown.
- `packages/pshermes-hermes-adapter/fixtures/agent-probe-layer.yml`: disables the
  prompt-router and installed Hermes handler, points the session owner at
  `session-pshermes-agent-probe`, and inserts only the experimental Agent.
- `packages/pshermes-hermes-adapter/test/agent-probe.test.js`: registered-subject
  stream/status, native Agent coexistence, interruption, teardown, unsupported
  operations, and the history-only restart guard.

The Agent uses the existing Hermes transport through a fixture-local facade:
its prompt listener is captured as a direct function, never registered as a
Host `pshermes/prompt` handler. The facade substitutes real scoped stream events
for the earlier synthetic subject and exempts only its exact registered Agent
from the agentless transport's guard. This is a reuse shortcut, not the final
adapter architecture. Hermes still owns inference, native tools and history.

## Actual checks

| Check | Result |
| --- | --- |
| Existing native factory left installed | **Pass.** No `setFactory` call; a new ordinary session was created by the native New Session UI. |
| Hermes registration with normal Host plugins | **Pass.** Mount reported `registered:true` for the dedicated probe identity. |
| Standard composer → Hermes with no prompt monkeypatch | **Pass.** Native send produced a real response beginning `AGENT-HERMES-OK`. |
| Streaming from that registered Agent | **Pass.** Browser paragraph mutations recorded 71 distinct states over about 7.1 seconds. |
| Ordinary native dsh in the same Host | **Pass.** A distinct session, `session-f08e4c1d-bdfb-4203-b9e8-44cc3e9353fd`, answered exactly `AGENT-DSH-OK`, then later `AGENT-DSH-SECOND`. |
| Standard Stop → Hermes interruption | **Pass with UX caveat.** A browser observer clicked the real `Stop generating` button after the `AGENT-STOP-2` prefix appeared. Streaming stopped, partial output remained, and the button disappeared. |
| Same Hermes context after Stop | **Pass within the running Host.** A later prompt asked for the identifier in the first user turn without repeating it; the reply was exactly `AGENT-HERMES-OK`. |
| Saved view after controlled Host/backend restart | **Pass.** The saved response and context-check answer remained readable. |
| No accidental new Hermes conversation after restart | **Pass.** Native send was rejected with `session/agent-busy`, whose reason explicitly said `history-only after restart; native Hermes resume is not implemented`. |

The first manual Stop attempt was too late: the model had already completed.
It is not counted as interruption evidence. The second attempt used a DOM
observer to click the standard button while output was still streaming.

The shared underlying adapter classifies `message.complete(status=interrupted)`
as an error, so the cancelled turn displayed **Failed**, **Stopped**, and
`hermes turn interrupted`. Cancellation transport works, but cancellation
outcome/UX mapping is **not finished**. No claim of a polished Stop flow is made.

## Tests and safety limits

The combined adapter/gateway/Agent-probe/echo/session/router suite passes
**39/39** tests. Syntax checks and whitespace checks pass. LSP probes timed out
and do not establish clean editor diagnostics.

Only known probe-owned Host/backend process trees were stopped for switching
and restart checks. No global Hermes stop command, credential edit, session
removal, factory replacement, or change to ordinary-session permissions was
performed. These tests used real providers and can consume quota. The composer
still shows the native dsh model/permission controls; they are **not evidence**
of Hermes' model or effective permissions.

The experimental Agent supports single text followups, status, `whenIdle`, and
cancellation. Queue editing, steering, injected context, attachments and
maintenance throw explicit unsupported errors. Native tools/approvals, plugin
HMR/unload, dsh child delegation, multi-owner concurrent inference, and native
Hermes history reconciliation were **not** tested here.

The restart guard intentionally makes an already-used probe session read-only
on the next Host: there is no persisted verified Hermes mapping yet. This
protects session affinity rather than silently creating a fresh conversation.
A browser reload in the same running Host does not trigger this guard.

## Reproduce and next decision

Use the existing `pshermes-poc` profile and the opt-in overlay:

```powershell
dsh --profile pshermes-poc --patch "$PWD/packages/pshermes-hermes-adapter/fixtures/agent-probe-layer.yml" --no-open --host 127.0.0.1 --port 0
```

Select the probe session for Hermes, and use native New Session for dsh. Do not
send test messages to unrelated stored sessions. On a fresh run after a previous
probe, use a new identity beginning `session-pshermes-agent-probe-`: override
**both** the `pshermes-session` row and `pshermes-hermes-agent-probe` config with
that same `sessionId`. This starts a distinct experiment, not a conversation
resume. Do not run another PoC Host holding the same Hermes backend concurrently.

**Finding:** a second factory is not necessary for coexistence. The public live
Agent registry can host this limited external-runtime handle alongside the
native factory. That removes the prompt-prototype and synthetic-event shortcuts
for the tested flow. It does **not** establish full Agent contract compatibility
or solve backend attachment/supervision, native resume, or Hermes delegation to
Pi/dsh. Adoption still requires an explicit ADR-0133/#2 decision and a narrower
production Agent contract or upstream capability boundary.
