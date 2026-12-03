# Hermes per-request usage: can an observer identify the right turn?

Run `node packages/pshermes/probes/run.mjs hermes-ring` with `PSHERMES_HERMES_SOURCE` and `PSHERMES_HERMES_PYTHON` set as for the existing `hermes` probe. All model traffic goes to the existing loopback fixture; the SQLite session and plugin registrations belong only to this run. No installation into a user profile. The new lane adds a Hermes observer, model switching, distinct input sizes, and a persistent fixture conversation to that harness.

## Identity checks

- `post_api_request` supplies the stored session ID, native turn ID, API request ID, route capacity, normalized usage, and tool-call IDs if any. Only the small numeric/identity subset is retained in memory. A `tool_start_callback` reports the provider's same tool call ID.
- The final text response has **no tool ID**. Instead `post_llm_call` sees the persisted final assistant row after persistence. Hermes' own `_persisted_turn_receipt` returns that final row ID to the gateway when available. Looking up `(stored session ID, final row ID)` identifies the native turn; for this one-tool fixture there is exactly one tool request and one terminal non-tool request. The probe checks reversed observation order and does not compare message bodies to select a sample. This does not establish a general join for turns with multiple terminal candidates.
- Native Hermes source: `agent/turn_response_intake.py::_fire_post_api_request_hook`, `agent/turn_finalizer.py::_apply_output_hooks` and its call after `_persist_step`, `tui_gateway/prompt_turn.py::_persisted_turn_receipt`, `agent/agent_runtime_helpers.py::_resolve_switch_context_length`. The gateway receipt is called on a real AIAgent result, not received over a WebSocket in this test.

## Result

The isolated model switch and tool continuation passed with 65,536 configured on A and 100,000 explicitly advertised for B. The verified input reads on B were **8,000** for the tool request and **12,000** for the final request: **20,000 cumulative input**, **12,000 / 100,000 latest pressure**. The fixture upstream verified exactly A/B/B and one matching tool result, and the runner removed the disposable home. This was not a render of the dsh ring or a two-session delivery test.

## Limits of this test

The first run inadvertently exercised automatic conversation titling: an extra model request broke the fixture's expected A/B/B sequence. Turning off title generation **only in the probe home** restored that sequence. The next run matched both request identities and prompt samples (8,000 tool / 12,000 final) but correctly rejected the expected window: the configured 100,000 belonged to the initial model, while Hermes reported 256,000 after switching. A source-model pin is not the destination's capacity. The fixture must specify the destination model's metadata independently of the initial model.

Production still needs a private cross-process handoff with exact-session/root-turn ownership, deduplication, fail-closed missing/ambiguous observations, handling for already committed tool steps, and stock WebUI verification. Do not broadcast a hook payload or use a turn aggregate as the latest single request. No product integration is enabled by this probe.
