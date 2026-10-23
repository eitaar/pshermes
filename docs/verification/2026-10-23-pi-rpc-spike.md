# Pi RPC spike for adapter parity (2026-10-23)

Goal: prove the RPC transport can carry the same feature set the Hermes adapter
already has — model selection, Stop, thinking/tool display, session resume — before
writing the Pi adapter. Transport choice is fixed by ADR-0061/0132/0134.

Environment: Pi 1.4.0, `dist/bundle/cli.js` spawned directly with
`PI_MANAGED_INSTALL_ROOT` (the managed `pi.cmd` is `spawnSync` with inherited
stdio and cannot be a long-lived child). CLI `--mode rpc`, JSONL on stdin/stdout.

## Results

| Check | Result | Evidence |
| --- | --- | --- |
| `get_state` answers | **pass** | response with full model object |
| Streamed text | **pass** | `message_update` / `assistantMessageEvent.text_delta`; final `message_end` is authoritative |
| Model selection at spawn | **pass** | `--provider custom-river-ai --model zai-org/GLM-5.3-Flash` reflected in `get_state` |
| Model selection mid-session | **pass** | `set_model` with `{provider, modelId:'deepseek-ai/DeepSeek-V4.1-Flash-1017'}` → success (note the field is `modelId`; `model` silently resolves to `undefined`) |
| Stop | **pass** | `abort` → `message_end.stopReason: "aborted"`, `errorMessage: "Request was aborted"`, partial text retained, `agent_settled` fires |
| Tool display | **pass** | `tool_execution_start` `{toolName:'read', args:{path:'package.json'}}` … `tool_execution_end` `{isError:true}` |
| Session persistence + resume | **pass** | second process with the same `--session-id` loaded `messageCount: 3` and recalled `ZEBRA-123` without re-sending it |
| Provider errors | **pass** (structured) | Codex quota → `stopReason:"error"`, `errorMessage:"Codex error: The usage limit has been reached"` |
| Thinking level control | **pass** | `set_thinking_level` accepted `off`/`high`/`max`; `get_available_thinking_levels` → off…xhigh |
| Thinking **deltas** rendered | **not observed** | no `thinking_delta` and `message_end` blocks were `["text"]` on the only models with quota |
| Extension UI | **required** | `setStatus`/`setWidget`/`notify` are fire-and-forget; `select`/`confirm`/`input`/`editor` block until `extension_ui_response`. A client that ignores them stalls |
| Startup latency | **20–36 s** | four queued commands all answered at 23.0 s and 36.3 s after spawn in two runs |

## Things that will bite the adapter

- **Cold start dominates.** ~20–36 s before the first response, mostly extension
  and index initialisation (the same run also prints "Session backfill complete",
  extension notifications). A warm child is mandatory for a chat path; without it
  the first Pi turn looks broken.
- **Effort is model-specific in practice.** With the default level (`medium`) both
  River models returned `400 Invalid inference request`; with `off` or `high` the
  same model answered normally. So `reasoningEfforts` per model is not cosmetic —
  it decides whether the request is accepted at all.
- **`set_model` needs `modelId`.** `{model: …}` yields `Model not found:
  <provider>/undefined` instead of a validation error.
- **Extension UI is in the critical path** for any dialog method; project trust and
  extension prompts arrive before commands are answered. Fire-and-forget status
  records can be ignored safely.
- **The child is the conversation.** Everything the adapter needs — history, model,
  thinking level, queue — lives in the child; a crash loses the live process while
  Session files on disk remain the canonical record.

## Not proven yet

- Thinking/reasoning **content** streaming: needs a model that actually emits
  reasoning and has quota (Codex is exhausted here).
- Mid-turn crash semantics: what Pi persists if the child is killed during a turn,
  and whether the session file is left consistent. This decides whether the Hermes
  "outcome unknown" gate can be reused as-is.
- Warm-child reuse across turns and the resulting TTFT (the samples above all
  include cold start).
- Where Pi session files should live for pshermes conversations: Pi's default
  session store (visible to the user's own `pi` usage, consistent with ADR-0001
  native ownership) vs a pshermes-scoped `--session-dir`. Product decision.

## Probe artefacts

`%TEMP%/pi-rpc-driver.mjs` (spawn + JSONL + extension-UI answers + abort-after-text),
`%TEMP%/pi-startup-probe.mjs`, `%TEMP%/pi-cmd-probe.mjs`, results `rpc1..11.json`.
Sessions were written under `%TEMP%/pi-sessions` for the resume test, not to the
user's Pi store. All prompts were trivial and no credentials are recorded here.
