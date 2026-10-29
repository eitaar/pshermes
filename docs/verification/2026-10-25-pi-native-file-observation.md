# Pi native file-observation mechanism probe

## Result and scope

**The supported native-operation seam works in Pi 1.4.0.** A diagnostic extension
reuses the public standard edit/write tool factories with operation callbacks,
observes before/after inside their native mutation queue, and attaches bounded
fixture evidence from `tool_result`. Actual direct tool calls run in an isolated
Pi RPC subprocess; results retain native edit metadata and reach both RPC and
Pi's real JSONL transcript.

This is **mechanism evidence, not the production feature**. No product source,
dsh source, installed package, user workspace, global Pi setting or running UI
was changed. The fixture is not loaded by the deployed adapter. It does not
establish full compatibility with the owner's permission/custom-tool extensions,
security against hostile concurrent filesystem replacement, or dsh UI parity.

## Reproducible files and command

- `packages/pshermes-hermes-adapter/fixtures/pi-file-observer-extension.js`:
  diagnostic observation, scripted provider and fixture policy gate.
- `packages/pshermes-hermes-adapter/fixtures/pi-file-observer.mjs`:
  disposable workspace/config/session roots, native RPC child and assertions.
- `packages/pshermes-hermes-adapter/test/pi-file-observer.test.js`:
  opt-in installed-Pi integration test.

Set `PSHERMES_PI_CLI` to the installed `1.4.0` bundle CLI, then run:

```sh
node --test packages/pshermes-hermes-adapter/test/pi-file-observer.test.js
```

The fixture checks the installed package version. It uses a fresh
`PI_CODING_AGENT_DIR`, dedicated session directory, offline mode and only its
explicit extension. A deterministic in-process provider emits real direct tool
calls through Pi's normal loop; no external model service is invoked. The child
fetch guard reports **zero fetch attempts**. Existing user extensions are disabled
for this child only, not edited or disabled globally. The real child and scratch
files are closed/removed afterward.

## Native contracts used

Primary source root on this machine:
`C:/Users/eitab/.pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent/`.

- `dist/index.d.ts` exports `createWriteToolDefinition`,
  `createEditToolDefinition`, their operation interfaces and
  `withFileMutationQueue`.
- `dist/core/tools/write.js`: mkdir/write execute within the native per-file
  queue. Capture in `operations.writeFile` is inside that queue, not an early
  `tool_execution_start` sample.
- `dist/core/tools/edit.js`: native validation, exact/disjoint replacement,
  BOM/newline handling, patch construction and the native queue remain intact.
  The diagnostic callback delegates to the same local filesystem operations as
  the original defaults; it does not reimplement replacement matching.
- `docs/extensions.md` and `examples/extensions/ssh.ts` document operation
  injection/reuse. Tool-result handlers compose with native details; tool-call
  gates and input mutation happen before tool execution.
- `dist/core/extensions/types.d.ts`: tool metadata exposes source information;
  this is a prerequisite for future custom-tool compatibility checks, not proof
  those checks exist in the diagnostic observer.
- [Versioned extension docs](https://github.com/earendil-works/pi/blob/v1.4.0/packages/coding-agent/docs/extensions.md)
  corroborate the public lifecycle contract. Installed implementation is the
  authority for this exact version.

The observer does **not** acquire an outer mutation queue around an already
queued standard tool, which could deadlock. Each call gets its own operation
closures, and result evidence is keyed by native session and tool-call ID.
No custom stdout protocol or generic history-comparison exclusion is added.

## Executed assertions

| Case group | Observed behavior |
| --- | --- |
| Create, overwrite, disjoint edit, no-op write | Proven absent-before creation, actual overwrite before-image, both applied edits, and identical before/after for the no-op. Native edit `patch` and `firstChangedLine` remain present. The first four evidence records match actual disk JSONL, not just `get_entries` memory. |
| Policy denial | A native `tool_call` fixture gate blocks write; no operation evidence is captured and no target file is created. This is a controlled gate test, not the owner's installed permission bridge. |
| Final input path | A native `tool_call` handler changes `redirect.txt` to `actual.txt`; capture names the actual applied target and no original-path file is created. |
| Failed edit | Missing replacement text stays a native tool error, leaves the file unchanged and does not invent applied evidence. |
| Same-file concurrent calls | Two direct model-issued calls start before either ends. Queued write captures absence → `one`; queued edit captures `one` → `two`. No wrong-call before-image or outer-queue deadlock. |
| Evidence boundaries | Binary, over-1-MiB, invalid UTF-8, outside-workspace, junction escape and directory targets carry unavailable reasons, not captured text. Native execution is unchanged: outside targets are disposable fixture siblings and still follow Pi's normal write behavior; directory write remains an error. |
| Per-turn budget | Four pairs of 1 MiB per side fit 8 MiB total; the fifth pair is omitted with `turn-limit`, without changing native tool success. |
| Abort after actual write | Fixture triggers Pi abort after filesystem write. The tool remains an error/aborted result but retains the proven applied content. Never interpret every error as proof that no file changed. |
| CRLF and BOM | Native edit preserves BOM and CRLF on disk, and capture retains those exact bytes decoded as text. `TextDecoder` must use `ignoreBOM: true` to retain the BOM; its default silently strips it and caused the first CRLF/BOM assertion to fail. |

All calls are direct: execution-end events have no `parentToolCallId`. The
fixture does not use nested command/codemode calls to stand in for direct
transcript tool results. Pending evidence is empty after the tested turns.

## Test results

- Focused new integration test: **1 passed, 0 failed, 0 skipped**, about 2.6 s.
- Both native mechanism probes and the adapter package regression suite, with
  `PSHERMES_DSH_ENTRY` and `PSHERMES_PI_CLI` set:
  **185 tests, 179 passed, 0 failed, 6 skipped**, about 16.0 s.
- Skips: five authenticated browser cases and the opt-in isolated Pi-question
  browser fixture. This is not the earlier multi-package browser suite.
- New fixture/test JavaScript passes `node --check`.
- Active LSP probes on all three new files timed out/inconclusive; no LSP-clean
  claim is made.

## Remaining work before product adoption

1. Verify source/identity-aware installation without replacing another extension's
   custom `edit`/`write` or changing its annotations, loadout, native policy or
   result redaction. The isolated fixture intentionally controls its tool set.
2. Harden race-aware path/file identity checks and capture failure degradation.
   The fixture's parent-realpath/lstat checks are not a general hostile-filesystem
   security guarantee. Queue ordering only serializes cooperating native tools,
   not arbitrary external processes.
3. Validate and bound serialized metadata including JSON escaping and the whole
   RPC record, not merely decoded file bytes. Test capture-I/O failures, changed
   file identities, interrupted cleanup, unsupported tool versions and redaction.
4. Connect retained native evidence to adapter tool/result metadata and stock
   call-shape requirements. Avoid stock write's false all-added fallback for
   missing evidence or identical overwrite.
5. Integrate the separately proven Cordis provider composition with validated
   production storage/restore, exact owned sessions and real Loader configuration.
   Do not introduce a second root provider or duplicate routes.
6. Complete installed-dsh persistence, native coexistence, authentication,
   browser/file-open and full idle Host-restart checks against a disposable view.

The original aggregate-list/restart requirements remain unchanged. The owner
rejected dsh source modifications; neither probe requires them. See the separate
[stock-plugin mechanism check](2026-10-25-pi-change-presentation-contracts.md).
