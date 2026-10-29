# Pi idle restoration and Plan Mode shutdown metadata

## Root cause

The completed creation view `session-pshermes-pi-6a5d5dbe-ea87-4c1c-9bc4-ee63b44298ec`
had `pending: false` and no active checkpoint. Its saved fingerprint exactly
matched the native transcript through the final assistant message. Two later
`custom` entries, both `plan-mode-state` with precisely
`{ "enabled": false, "awaitingAction": false }`, caused the mismatch.

The installed `@narumitw/pi-plan-mode` extension calls `persistState()` on
`session_shutdown` even when Plan Mode was never enabled. Pi's orderly RPC
shutdown runs extension disposal after the adapter has saved its settled turn.
This was not evidence of a lost prompt or unfinished model execution.

## Narrow fix

`src/pi-runtime.js` now treats Plan Mode snapshots as neutral only when **every**
Plan Mode state record has exactly those two false-valued fields. If any record
contains enabled mode, a pending action, saved plan, tool policy, runtime override
or an unknown additional field, all Plan Mode records remain compared.

Parent links and active leaf are normalized through neutral entries, as already
happened for observation-memory metadata. Messages, context edits, actual branch
moves and arbitrary custom state remain checked. Pending outcomes still block
startup before any native request; no unknown turn is automatically settled.

Old-format fingerprints are accepted only on an exact snapshot match. Startup
can walk backwards through appended neutral metadata only while the normalized
canonical fingerprint stays identical and each removed record is the active
leaf. This also handles an old checkpoint already containing an idle Plan Mode
snapshot followed by another shutdown snapshot. It is not an unconditional
rebaseline, history import, guard reset or resend.

## Verification

- Watched the idle-restoration regression fail with `Pi canonical history
  changed; reconciliation required`, then pass after the fix.
- Separately watched legacy-hash regressions fail before their compatibility
  changes, including repeated shutdown snapshots, then pass.
- Tests preserve refusal for meaningful Plan Mode state, extra fields, real
  enabled-to-disabled transitions, branch changes and malformed metadata cycles.
  Genuine unknown outcomes, model mismatches and effort-change guards retain
  their existing tests.
- Final Pi runtime tests: **33 tests, 32 passed, 0 failed, 1 existing skip**.
- Final adapter suite with installed dsh/Pi opt-ins: **210 tests, 202 passed,
  0 failed, 8 opt-in skips**, about 20.2 seconds. The two change-browser cases
  were previously run separately; this count does not claim a new browser run.
- Real Pi 1.4.0 with the owner's default extensions restored a private copy of
  the actual transcript using the final code: `ready`, same native identity,
  GLM-5.3-Flash / custom-river-ai, `pending: false`. Only `get_state`,
  `get_entries` and the existing startup `set_thinking_level` were requested.
  Assertions confirmed the original transcript and mapping store were unchanged.
- A positively owned test Host with the initial fix also restored the original
  view through authenticated settings: `ready`, `recoveryRequired: false`, same
  native identity, `pending: false`. Its canonical messages remained byte-for-byte
  equivalent: **1 user message and 2 tool results**, no additional system,
  assistant or tool messages. Summary seq 25 still returned note.txt, +1/-0.
- Only `pi-runtime.js` was deployed to the test profile, after checking the
  installed baseline and making a private backup. No profile configuration,
  credentials, stored pending markers or canonical messages were manually edited.
- Syntax checks and `git diff --check` pass. Active LSP rechecks are inconclusive
  on both changed JavaScript files, not a confirmed clean result.

Private drivers: `%TEMP%/pshermes-pi-restore-readonly.mjs` and
`%TEMP%/pshermes-pi-restore-host-check.mjs`. Tokens and transcript text are not
included here. An interrupted final multi-tool run produced no usable result;
its positively owned replacement Host was subsequently confirmed stopped. The
final package suite and private-copy Pi probe above were rerun explicitly.

## Remaining boundaries

No inference, tool, prompt, discard or recovery command was submitted for these
checks. New-turn sending and a new screenshot of the ready composer were not
verified. Meaningful Plan Mode history still requires reconciliation; this is
not general Plan Mode compatibility. Full file-change failure/limit coverage,
live native aggregate delegation and crash-safe change publication remain open.
