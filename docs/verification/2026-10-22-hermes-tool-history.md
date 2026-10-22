# Hermes reasoning and tool history in native dsh Chat (2026-10-22)

**Pass on the pinned PoC, dsh `0.2.1-rc.2`.** Native Chat now displays provider
reasoning as Think disclosures and Hermes tool calls as expandable IN/OUT cards.
Terminal command history is the `terminal` tool's command arguments and returned
output/exit status, not the operating system's shell history.

## Changes

- `packages/pshermes-hermes-adapter/src/projection.js` translates public Hermes
  `reasoning.delta`, `reasoning.available`, completion reasoning, `message.interim`,
  `tool.start`, and `tool.complete` into standard dsh stream and session events.
- `src/index.js` retains transport, native-session filtering, timeout, turn
  ownership and failure handling, and delegates presentation to that translator.
- `test/adapter.test.js` covers reasoning separation/fallback deduplication,
  command arguments/results, duplicate lifecycle notifications, failed exit
  status, unknown results, parallel calls, reused interim text, and different
  steps for reasoning before/after tools.

The registered-Agent experiment reuses the same translator. No new dsh renderer,
provider call, tool execution broker, permission setting or dependency was added.
Hermes still executes its own tools and owns canonical history. Only normalized
presentation facts are stored; raw native event envelopes are not debug-logged.

## Important implementation constraint found in the browser

The native Chat assistant projection is keyed by `(turn, step)` and its
`settleMessage` replaces that step's blocks. Several `assistant/message` events
in one step therefore preserve raw log data but hide earlier reasoning in Chat.

The translator now closes each assistant/tool phase as a separate step. Parallel
tool starts are collected into the same phase, advertised together in a single
assistant settlement, then written as paired `tool/call` and `tool/result`
records before closing that step. Live tool-call chunks show commands while
running; persisted results appear when that phase settles. Missing completions
are explicitly marked `TOOL_OUTCOME_UNKNOWN`, never retried or called success.
The next model phase opens a new step so both reasoning disclosures remain.

## Actual checks

A fresh dedicated Agent-probe session was asked to:

1. Execute exactly one terminal command: `printf "PSHERMES_HISTORY_V2_OK\n"`.
2. Read this repository's `AGENTS.md` with `read_file`.
3. Report the results briefly, without edits, networking, or other commands.

Observed in native Chat:

- **Two Think disclosures**, one before and one after the tool activity.
- **terminal card IN** contained the exact command; **OUT** contained
  `output: PSHERMES_HISTORY_V2_OK`, `exit_code: 0`, `error: null`.
- **read_file card IN** contained the requested absolute path; **OUT** contained
  the actual 17-line, 652-byte `AGENTS.md` content and its metadata.
- One normally completed turn spanning three presentation steps.
- A page reload reconstructed both Think disclosures and both tool cards,
  including the full IN/OUT values. Browser error list was empty.

An independent read of the compressed on-disk Session log was passed through
the installed dsh `restoreReleasedV4Artifact` validator. Result: **pass**, two
paired calls/results, reasoning at steps **1 and 3**, final turn completed.
This checks advertised call lifecycles, step closure and message/source
relationships, not just mock append acceptance. The validator accepts the logical
header, so the JSONL header's `type: session` envelope was removed before the
check; no stored data was altered.

The combined adapter/gateway/Agent-probe/echo/session/router suite passes
**47/47** tests. Syntax and whitespace checks pass. Active LSP probes timed out
and do not establish clean editor diagnostics.

## User test

The running session was renamed **Hermes 思考・ツール履歴** and its WebUI was
opened in the default browser. In Chat:

1. Expand **Completed in …** for the turn.
2. Expand **Called tools**.
3. Expand **Think** or the desired **Tool call** to inspect it.

Only new turns processed by this version receive the additional projection.
Previously omitted tool history is not retroactively imported. Old sessions
were retained, not deleted or migrated. The previous idle test Host/backend
was stopped only after confirming it was not generating, and a fresh probe
identity was used to respect the existing native-resume guard.

## Boundaries

- Display only provider reasoning Hermes actually publishes. No fabricated
  reasoning and no conversion of diagnostic/spinner `thinking.delta` notices
  into model thoughts. Providers or Hermes settings that suppress reasoning
  cannot be made to reveal it by this display adapter.
- Shell commands are shown under the real Hermes tool name (`terminal`), not
  relabelled as a native dsh shell execution.
- Tool output can contain sensitive content, just as in the owning runtime.
  It stays in the local session projection and is not printed to Host logs.
- This does not implement old native-history reconciliation, live line-by-line
  shell output, central approval enforcement, or full Agent contract support.
- The Agent-probe remains opt-in. Cancellation UX and native Hermes resume
  limitations from the coexistence report are unchanged. No ADR was amended.

## Inspected primary implementation sources

- Installed Hermes: `tui_gateway/contracts/events.py`, `agent_callbacks.py`,
  `tool_progress.py`, and `prompt_turn.py`.
- Installed dsh: `dsh-session/lib/types/types.d.ts`,
  `dsh-session-format-v3-to-v4/lib/index.js` tool relationship validation,
  `dsh-agent-loop/lib/index.js` tool call/result construction, and
  `dsh-client-ui-chat/lib/client.js` `settleMessage`/`assistantDefinition`.
