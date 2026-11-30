# Hermes accepts a model switch but refuses the next input

Read-only investigation of the owner's screenshot `pi-clipboard-0bc81876-388b-4673-b290-ae5a6c3eaf5a.png`. No product edits, Host restart, live model changes, new conversations or inference were performed during this investigation. This report is the only repository file added.

## Finding

The adapter does not reconcile the native history change made by a successful Hermes model switch. The next prompt fails its history fingerprint guard before `prompt.submit`.

The screenshot shows both model controls on `gpt-6.1-sol`, an earlier assistant answer identifying itself as `gpt-6-sol`, and subsequent unanswered inputs. The earlier answer is not evidence of the model serving a later request.

## Owner-session evidence

Read `state.db` using SQLite `mode=ro` and `query_only=ON`, and read the adapter mapping without writing either:

- Native session: `20261114_152445_fe661e`.
- View: `session-pshermes-hermes-4587f3b0-afe6-4a9f-bacf-d789e223653a`.
- Last ordinary assistant row: 318, 15:25:26 UTC.
- Model-switch row 319: `gpt-6-luna`, 15:25:31 UTC; subsequently deactivated.
- Model-switch row 320: `gpt-6.1-sol`, 15:26:42 UTC; active.
- No later ordinary input rows were present in that native session at inspection.
- Native session row names `gpt-6.1-sol`, with `ended_at = null`.
- Adapter view names `gpt-6.1-sol/custom:openai/high`; mapping has `pending: false`.

The installed adapter's `src/runtime.js` and the repository copy have identical SHA-256: `c66aeeb56695b1aec5a947e3c1b4c14a75b01d5b12d1e463fffa9bff5dc9d579`.

## Source chain

1. Hermes `tui_gateway/model_switch.py:298-301` persists the runtime and calls `_append_model_switch_marker` after the live switch. The source root is `C:/Users/eitab/AppData/Local/hermes/hermes-agent`.
2. `tui_gateway/server.py:1823` implements that marker: it changes in-memory history and appends a durable `role=user`, `display_kind=model_switch` row, deactivating earlier switch markers.
3. `tui_gateway/methods_session.py:1996` returns the raw history count together with a display projection. `tui_gateway/session_history.py:228,305` hides `[System: ...]` markers from that projection.
4. Adapter `packages/pshermes-hermes-adapter/src/runtime.js:102-116` falls back to `readCanonicalHistory` when the count exceeds the projected length. `src/gateway.js:71-112` supplies active raw exported rows. Thus a switch can change both the history contents and the representation being fingerprinted.
5. `src/runtime.js:377-433` confirms and persists the new model/effort, but never reconciles the saved history fingerprint. `src/mapping.js:5-11` hashes the entire JSON messages array.
6. The next submission reaches `src/runtime.js:201-203`, compares native history with the old fingerprint, and throws `Hermes history is unverified or changed; reconciliation required before sending`. This is before `prompt.submit`. The outer catch tags it `notDispatched`.

## Isolated verification

Two inline, in-memory Node probes imported the unchanged production `createRuntime`. Neither connected to a live service or wrote a session:

- Model switch adds a visible marker: `setModel` succeeds; the following `submit` is refused with the history error and `notDispatched=true`; zero `prompt.submit` calls.
- Native-shaped hidden marker: history count becomes 3 while display messages remain 2; canonical-history fallback executes once; `setModel` succeeds but the following input is refused; zero `prompt.submit` calls.

Both assertions passed. Existing `test/agent.test.js:49-58` model-switch fake only updates model/provider and does not mutate history, so it does not exercise this failure even where follow-up tests exist.

## Correction and limits

The earlier claim that the owner's problem was a permanently expired session and expected behavior was unsupported and does not explain this screenshot. A 503 alone does not identify expiry. This session has persisted model-switch records, no end timestamp, and no pending unknown-outcome mapping.

This investigation establishes the source defect and reproduces it in isolation, strongly matching the owner's native records. It did not capture the exact live exception for the owner's unanswered click. It did not validate wire-level provider identity or successful inference after a repair. A direct `zstdDecompressSync` inspection returned only the first frame/header; it was not used as evidence that later dsh events were absent.

No fix was applied during the investigation above. A repair must verify the pre-switch baseline, account for the expected native switch mutation, and establish a verified post-switch baseline without accepting unrelated history divergence. Simply deleting the history guard or blindly refreshing its fingerprint would weaken the safety invariant.

## Subsequent minimal repair

After the owner requested a minimal fix, `src/runtime.js` gained 29 lines inside `setModel`. It captures raw histories alongside the existing fingerprint representation, verifies the pre-switch fingerprint, and only accepts unchanged history or replacement of prior model-switch markers by the exact requested model/provider marker. It then saves the verified post-switch fingerprint. Failures leave the fingerprint unchanged; an already confirmed native model still remains reflected in the view.

`test/agent.test.js` now models the hidden marker and raw export. Five new regressions cover repeated switches followed by input and remount, pre-existing history drift, unrelated edits during switching, an unexpected marker, and export failure. All five failed against the original implementation. With the repair, all 48 agent tests passed.

Full package verification:

- Ordinary `npm test`: 597 tests, 438 pass, 1 fail, 158 skipped. The unchanged `backend-startup.test.js` attached to the already-running Hermes instead of starting its deliberately invalid executable.
- Re-run with a process-local `HERMES_GATEWAY_LOCK_DIR` pointing at an unused temporary location: 597 tests, 439 pass, 0 fail, 158 skipped. No Host shutdown or global configuration change.
- `node --check` on both changed JavaScript files and `git diff --check`: passed.
- Active LSP probe: no reported errors, but both files were inconclusive, not confirmed clean.

At completion of the code/test step, the patch had not been installed into the running WebUI or tested with paid inference. It prevents future occurrences; it deliberately does not silently rebaseline owner conversations already carrying a mismatched fingerprint.

## Owner-authorized installation

The owner subsequently requested installation. Hermes active sessions were idle; passive dsh state checks for the live Pi child and pending mappings reported `running: false`. Startup preflight passed with zero native sections requiring replacement.

The previous installed `runtime.js` was backed up under `%TEMP%/pshermes-hermes-switch-01a1d927-backup/`. Only that differing production file was replaced in `C:/Users/eitab/.dsh/profiles/web/node_modules/@pshermes/hermes-adapter/src/`, and the local npm tarball was refreshed. Repository, installed file and tarball entry match SHA-256 `8cb4c50173becb73e80ac975b6477a3782ad7992f6e2b0e673d939bd4fb7b254`.

The old Host task and its children were stopped; Hermes absence was confirmed. The installed startup CLI launched a new Host with `--profile web --stopped -- --no-open --host 127.0.0.1 --port 7420` (Host PID 20036, background task `b522cf3ac`, no automatic timeout).

Readiness task `b06082970` verified the new private login URL returned 303, authenticated HTML returned 200, and `/api/pshermes/hermes/models` returned 200 with three models. The tokenized URL was passed directly to the system browser without logging its credential.

The agent executed no post-install inference or model switch and repaired no existing conversation fingerprint. The owner subsequently reported testing both Pi and Hermes and that the problem appeared fixed. This is owner-reported real-WebUI confirmation, not a separately captured agent browser trace. The known DeepSeek catalog HTTP 401 fallback warning remains unrelated to this Hermes fix.
