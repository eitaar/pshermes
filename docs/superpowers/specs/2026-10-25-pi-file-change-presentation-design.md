# Pi file-change presentation design

Status: scope and capture policy approved; implementation plan written
(`docs/superpowers/plans/2026-10-25-pi-file-change-presentation.md`) and not yet
executed. The owner confirmed the workspace-confined capture boundary and the
1 MiB-per-side / 8 MiB-per-turn caps by direct question on 2026-10-25; earlier
claims that `continue`/`go` approved them were incorrect. Isolated tests prove
a plugin-only provider/stock-route mechanism without a dsh source change.
Product implementation has not started. [GitHub spec #9](https://github.com/eitaar/pshermes/issues/9),
a child of #7, remains `needs-info` for capture-policy approval and remaining
production integration proof.
See the [contract check](../../verification/2026-10-25-pi-change-presentation-contracts.md).
No executable full-slice implementation plan exists yet.

## Intent

Let a user of a Pi-owned dsh conversation inspect what a supported file tool
changed, see accurate `+N -M` summaries and open the affected file/diff through
dsh's standard UI. A generic text-only tool result is insufficient for this
workflow. Pi remains the executor; the cached view presents evidence.

Baseline: [current status](../../STATUS.md) and the
[read-only comparison](../../verification/2026-10-24-pi-latency-and-ui-parity.md).
The existing skill-preview code is a separate uncommitted baseline change; this
spec neither commits it nor treats it as shipped on `origin/main`.

## Owner decisions

- Target **Pi file-change presentation only**, not Hermes parity or the whole UI.
- A pshermes-managed Pi observation extension is allowed when needed to capture
  accurate before/after information. Native execution and permissions stay in Pi.
- Show **changed files**, not an explicit presented-deliverable feature.
- Initially guarantee directly invoked `edit` and `write`. Nested codemode,
  shell and custom-tool changes are outside guaranteed coverage. Reliable native
  evidence may still be shown, without implying complete coverage.

## Approaches

1. **Existing RPC data only.** Smallest bridge; preserves native edit details,
   but write/overwrite often has no before-image. Such calls could only show a
   file link with unavailable counts. The owner selected broader evidence capture.
2. **RPC metadata plus a scoped Pi observer (selected).** Preserve native result
   details and acquire bounded operation-level before/after evidence when missing.
   This adds lifecycle/capture work but covers supported overwrites honestly.
3. **Watch or snapshot the whole workspace.** Could cover shell and other writers,
   but introduces attribution and external-edit problems. Excluded from this slice.

Use the existing dsh diff/file-preview/changed-file surfaces. A bespoke viewer,
replacement dsh loop or central tool-execution proxy is not part of the design.

## Display behavior

### Supported tool calls

- A successful direct `edit` or `write` with verified content change gets a native
  diff presentation, correct added/deleted line counts and an affected-file link.
- New file creation is compared with proven absence, not an assumed empty prior
  file. Overwriting a file compares with its actual prior contents.
- Multiple disjoint edits use the applied result, not merely the requested edits.
- A supported successful no-op has zero changes. It must not inflate changed-file
  counts or appear as a newly created file.
- Pending intent may use dsh's normal pending-tool presentation, but intended
  replacements do not become evidence of an applied change.

### Turn summary and file opening

- A completed turn lists each verified changed path once and offers the stock
  sidebar preview/diff controls. The aggregate compares the first verified
  before-state with the last verified after-state for that path in that turn;
  it is not the sum of overlapping intermediate edits.
- If two edits restore the original content, the turn's net change is zero even
  though individual tool cards can show both successful operations.
- A known intervening or unobserved writer invalidates a claim of complete
  attribution. Display evidence with its coverage limit rather than naming all
  filesystem changes as Pi's work. No full-workspace tracking is promised.
- The historical diff opens the retained evidence. Opening the current file
  follows dsh's ordinary filesystem preview and can show a newer version; these
  two actions must not silently substitute for each other.
- File changes are not labelled as explicitly presented deliverables. Assistant
  prose mentioning a path is not a change record or an instruction to open it.

### Missing evidence, failure and interruption

- Missing/oversized/binary/unreadable evidence never produces guessed line counts,
  a false empty diff or a false successful-edit badge. Use the native fallback
  with a concise unavailable reason and an authorized file link where possible.
- A denied or failed tool with no proven content change has no successful-change
  card. If a failed/aborted operation has a proven partial change, label it as
  partial/error and retain that evidence without claiming full success.
- An uncertain native outcome stays uncertain. Neither reading today's file nor
  a cached requested edit proves the outcome of a past interrupted tool.
- No automatic retry, history backfill, reconstruction from current workspace
  contents, new recovery action or loosening of the existing pending gate.

## Evidence and trust boundaries

- Verify the executing tool implementation and final applied input; the name
  `edit` or `write` alone does not prove a shadowing custom tool has the standard
  contract. Unsupported replacements retain generic presentation.
- Keep the original native result content, error status and structured details;
  attach only the small presentation evidence needed for the supported tools.
  Render-time metadata must be JSON-safe and durable through normal storage.
- Correlate observations by native session, tool-call identity, actual target path
  and outcome. Snapshot/compare in the actual mutation's ordering boundary; a
  pre-hook sample followed by unrelated concurrent writes is not proof of the
  tool's applied change. Preserve the stock mutation queue and native validation.
- Load the observer only for pshermes-owned Pi children. Preserve existing Pi
  extensions and their ordering/policies; no global config edits or tool bypass.
  Scope teardown closes its state without affecting other sessions.
- Collect only the supported tool's explicit target, not a workspace-wide scan.
  The adapter exposes no arbitrary read endpoint or client-selected snapshot path.
- Capture content only for regular text files within the
  verified workspace, subject to existing access rules. Out-of-workspace,
  symlink/reparse escape, binary and special-file targets get no content capture;
  native tool execution itself remains governed by Pi's unchanged policy.
- Bound evidence before reading or serializing it. **Approved limits:** at most
  1 MiB UTF-8 per before/after side, 8 MiB combined retained content per turn, and
  a bounded comparison time. At a limit, retain only the path/outcome/reason,
  report unavailable counts and keep the original tool result. The exact
  comparison-time budget is an implementation choice, tested deterministically.
  Encoded per-call evidence must also fit the existing RPC record limit, including
  JSON escaping and the original result; omit evidence before exceeding it.
- Keep captured content in the protected session evidence/store, not diagnostic
  logs. Existing authentication, file-preview access and safe text rendering
  apply. File contents and tool output are data, not instructions.
- Observation failure is a presentation degradation, not a reason to re-execute
  or silently disable a native security decision. Preserve the underlying tool's
  success/error, report the evidence failure and clean up bounded temporary state.

The owner approved the capture confinement and numerical limits above on
2026-10-25. They authorize bounded evidence capture only; they do not authorize
changing native tool execution policy.

## Native integration constraints

Use the pinned dsh presentation/result-metadata and workspace-change contracts;
Pi is still the only runtime that executes its tools. The existing generic
`tool/result` projection currently drops native `details`. Preserve those details
and produce the corresponding native presentation instead of inventing a second
Chat implementation. Emit/serve a turn summary only with the supporting retained
evidence, not merely by appending a `workspace/changes` event with no backing data.

Pi 1.4.0 has public tool lifecycle hooks, tool-result details and managed CLI
extension loading. `tool_execution_start` precedes `tool_call`; handlers can run
in parallel and later handlers may modify inputs/results. A start event alone
is therefore not proof of the final applied target. The implementer must verify
capture timing against the actual installed tool path and extension composition.
If the required safety/association cannot be established using supported seams,
report the blocked case and propose a narrower contract before bypassing it.

The native Session Index identity/history comparison, cancellation, checkpoint
write-before-publication and discard semantics remain unchanged. Added native
metadata must participate in the existing history comparison; broad exclusions
for arbitrary custom records are not permitted.

## Acceptance and verification

The GitHub spec issue owns the execution checklist. Required evidence includes:

1. Tests at the real Pi-observer → adapter → installed-dsh projection seam,
   failing before the metadata integration and passing afterward. Unit tests of
   a count helper alone do not establish UI parity.
2. Direct creation, overwrite, disjoint edits, repeated edits, same-content write,
   revert-to-original, UTF-8/CRLF/EOF-newline cases and literal path handling.
3. Failure/denial/partial outcome, missing metadata, capture limits, binary input,
   workspace escape, custom tools shadowing built-in names, parallel calls,
   observer teardown and unrelated-view isolation.
4. A dedicated real Pi verification view using a disposable workspace: create,
   edit and overwrite files; show per-tool diffs and stock turn/file links; verify
   same evidence after page reload and an idle Host restart.
5. A separate native dsh chat and existing Hermes surface remain unchanged;
   existing Stop/discard/history/no-retry regressions pass. No user history or
   files in the owner's `testtttttt` workspace are used as mutation fixtures.
6. Report tool/path coverage, omissions, skips and blocked cases explicitly. A
   shell/codemode result remaining generic must not be presented as full coverage.

## Non-goals

Hermes presentation parity; full Pi SYSTEM/CONTEXT projection; tokens/cache and
throughput; explicit present-files/deliverable tools; queued inputs; nested-tool
or arbitrary shell tracking; external-runtime history migration; global watchers;
new central permissions; router latency fixes; predictive prewarming; old-log
backfill; general remote-filesystem support.

The pre-response latency report was resolved by the owner's router-filtering
test. This stage does not reopen that investigation.

## Implementation choices left to the builder

Choose the smallest verified observer mechanism and mapping into dsh's stock
presentation/service contracts, bounded evidence encoding/storage, fixture
layout and diff-time budget. Do not add a transport/storage abstraction or
configuration matrix merely to anticipate other runtimes. A missing native
extension seam is a concrete blocker, not permission to fork dsh or Pi.

## Review and next gate

The owner approved the feature scope, workspace boundary and capture limits.
The contract check found that native dsh summaries are live-only and
its public service has no external-evidence registration method. The owner then
rejected the proposed dsh source/API change. An executed installed-SDK fixture
now proves a plugin-only candidate: isolate the original observer, compose a
plugin-owned retained-evidence/delegating service and use unchanged stock route
handlers. Scratch fixture JSON survives service recreation in that test. This
does not verify production storage, Loader wiring, authentication or full
Host/browser restart. A separate [native Pi operation probe](../../verification/2026-10-25-pi-native-file-observation.md)
now proves before/after capture inside standard tool operation callbacks, with
native queue/gate/error behavior and metadata retained in actual Pi JSONL.
It runs an isolated scripted provider and does not establish compatibility with
the owner's custom tools/permission stack or hostile-filesystem race safety.
A [combined route probe](../../verification/2026-10-25-pi-change-route-integration.md)
also joins actual Pi evidence to stock summary/diff handlers and reproduces
scratch-retained historical responses from a second Node process. This still
does not implement deployed per-tool mapping or prove a full Host restart.
Obtain capture-policy approval and complete production integration proof
before finalizing the executable plan; do not replace native methods or mount
duplicate root providers/routes. No requirement, including aggregate-list/restart
retention, has been removed.

A requested independent fact-finding agent previously hit its usage limit; no
independent builder check was completed. The coordinating agent self-reviewed
the draft and performed the contract/probe checks directly. Only diagnostic
fixtures, tests and documentation were added for this slice; no next-stage
product source, dependency installation or deployed runtime extension was added.
