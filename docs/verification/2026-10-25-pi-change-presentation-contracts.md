# Pi change-presentation contract check

## Purpose and result

The owner selected Pi change presentation and authorized isolated plugin-only
feasibility checks. Workspace confinement and 1 MiB-per-side / 8 MiB-per-turn caps
are proposed policies used by fixtures, not explicitly approved product limits.
The earlier claim that `continue` approved them was incorrect. No file-change
product source has been added.

**Current result: a plugin-only service composition passed the installed-SDK
probe; a dsh source/API change is not required for the demonstrated path.**
The existing observer can generate live summaries from Pi-style projection under
specific Git/timing conditions. A Cordis-isolated original observer plus a
plugin-owned root provider can also serve retained fixture evidence through the
unchanged stock summary/diff route handlers after provider recreation.

The original finding that the native service has no registration method and
loses its temporary state remains true. Inferring that dsh source modification
was necessary was incorrect. Full production planning still needs real Pi
capture, bounded durable storage, deploy composition and lifecycle verification;
this probe alone does not deliver the requested feature.

## Versions and sources

Inspected the locally installed packages:

- `@deepseek-ai/dsh`, `dsh-workspace-changes` and `dsh-client-ui-deliverables`:
  `0.2.1-rc.3`.
- Pi coding agent: `1.4.0`, matching the adapter's version gate.
- Repository baseline: `deef2c4` plus the existing uncommitted skill-preview work.

Installed dsh package root on this machine:
`C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/`.
The source paths below are relative to that root, not to this repository.

| Contract | Inspected source and implication |
| --- | --- |
| Service methods | `dsh-workspace-changes/lib/types/types.d.ts`: `WorkspaceChanges` exposes only `summary(sessionId, seq)` and `diff(sessionId, seq, index, signal)`. There is no public external-record registration/provider method. Both may return undefined when this Host never recorded the event. |
| Durable event | Same file: `workspace/changes` contains only `{ turn }`. It is not a durable copy of the summary or file contents. |
| Recorder lifetime | `dsh-workspace-changes/lib/types/recorder.d.ts` and `lib/index.js:755–763`: retained records and captured files live in the recorder's temporary directory; disposal clears the map and removes that directory. |
| Service implementation | `dsh-workspace-changes/lib/index.js:1019–1022`: requests resolve only through the plugin-private `byId` recorder map. Appending an event in the adapter does not populate it. |
| Capture ordering | `dsh-workspace-changes/lib/index.js:1067–1100`: its capture barriers use native dsh filesystem intents and `tools/pre-execute`, not Pi's separate-process file mutations. Do not simulate tool execution through dsh just to trip these hooks. |
| Stock HTTP routes | `dsh-client-ui-deliverables/lib/index.js`: `/api/changes.summary`, `/api/changes.diff` and `/api/changes.open` use that service. Summary/diff return 404 when evidence is unavailable. These are authenticated native UI routes, not adapter-owned injection points. |
| Cordis interception | `cordis/lib/types/context.d.ts`: `intercept` merges service configuration for descendant contexts. It is not a general provider/writer extension API for an already mounted global changes service. |
| Per-tool presentation | `dsh-tools/lib/types/presentation.d.ts` and `dsh-tool-fs/lib/types/diff.d.ts`: diff views can be derived from replayable `tool/result.meta`. This is separate from turn summaries served by `workspaceChanges`. |

Current upstream documentation corroborates the lifetime limitation explicitly:
[Deliverables, durable events and served summaries](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/deliverables.md).
It states that a reopened conversation after a Host restart has no changed-files
card for earlier turns. Retrieved through Context7; the installed declarations
and implementation above remain the version-specific authority.

## Pi observation facts and remaining proof

- `src/pi-runtime.js` currently forwards only text and error state at
  `tool_execution_end`; `src/projection.js` does not persist native details in
  `tool/result.meta`. These are concrete adapter seams, not a complete solution.
- Pi's documented extension loading and tool-result details can carry a managed
  observer and its bounded metadata without inventing stdout protocol records.
- `createWriteToolDefinition` and `createEditToolDefinition` expose operation
  injection; write executes its actual mutation inside `withFileMutationQueue`.
  The later [native Pi operation probe](2026-10-25-pi-native-file-observation.md)
  verifies this seam with real direct calls, concurrent same-file operations,
  native errors/gates and JSONL evidence. It remains diagnostic, not a production
  observer installed alongside the owner's existing extensions.
- A snapshot from `tool_execution_start` is insufficient: final input may change
  in later `tool_call` handlers. Wrapping a native operation must preserve
  extension permission gates, the actual applied path and the queue boundary.
  Acquiring the same non-reentrant mutation queue around an already queued tool
  risks deadlock; it is not an acceptable shortcut.
- Custom tool shadowing, failed/aborted partial operations, capture limits and
  extension teardown still require installed-Pi tests before claiming coverage.

## Executed plugin-only probe

After the owner authorized checking the existing plugin path, added an isolated
installed-SDK fixture and test:

- `packages/pshermes-hermes-adapter/fixtures/native-changes.mjs`
- `packages/pshermes-hermes-adapter/test/native-changes.test.js`

The fixture runs the real installed SessionStore, local filesystem/subprocess
providers and workspace-changes plugin with the repository's real
`createProjection(..., harness: 'pi')`. A disposable external filesystem writer
stands in for Pi execution. No product source or installed dsh code is changed.

| Case | Executed assertion |
| --- | --- |
| Git baseline complete before mutation | Natural projected `turn/start`, tool call/result and `turn/end` produce a real service summary: one file, +1/-1, and matching historical diff hunks. No synthetic Agent lifecycle event or dsh tool execution is needed to make this positive case work. |
| Mutation before the delayed first Git snapshot | No summary is produced: the baseline already contains the after-state. |
| Git-ignored target | No summary: separate-process writes do not pass through native filesystem capture intents. |
| Workspace outside a Git repository | No summary for the external write, again without native capture intents. |
| Recreate observer after a successful summary | Existing session event remains, but the new observer cannot serve its old summary. This is observer recreation, not a full Host restart test. |
| Isolated original observer + plugin-owned provider + stock routes | A fifth scenario uses Cordis `isolate('workspaceChanges')` for the unmodified official observer and `provide('workspaceChanges', ...)` for a root provider that delegates absent evidence. It persists an explicit fixture summary/diff to scratch JSON, clears/recreates both providers, reloads that fixture and receives HTTP-handler responses 200 for summary/diff and 404 for a missing diff index. Native methods are never patched. |

The three expected-negative fixtures use a test-only awaited
`agent/turn-stopping` event to drain pending recorder work before asserting
absence; it is not a production workaround. The positive fixture waits for the
naturally emitted summary and records exactly two snapshots.

Executed command, with `PSHERMES_DSH_ENTRY` set to the installed dsh CLI entry:

```sh
node --test packages/pshermes-hermes-adapter/test/native-changes.test.js
```

Latest focused result: **1 test passed, 0 failed, 0 skipped**, containing four
workspace/timing cases plus the fifth provider/route-replay scenario, about
5.5 seconds. The expanded suite also passed:

```sh
node --test packages/pshermes-hermes-adapter/test/*.test.js
```

With the installed-SDK environment set, this package run reported **184 tests,
178 passed, 0 failed, 6 skipped**, about 20.8 seconds. The skips were five
browser cases and the opt-in isolated Pi-question browser fixture. This is not
the historical multi-package authenticated-browser suite.

Both new JavaScript files passed `node --check`; active LSP probes were
inconclusive, not confirmed clean. Disposable workspaces and plugin resources
are cleaned up by the fixture.

The composition scenario mounts the real installed `dsh-client-ui-deliverables`
plugin but uses a fixture `connection.fetch.register` map and stubs unrelated
services. It directly invokes registered route handlers; it does not test
Connection authentication, browser rendering, actual loader bundle rewiring,
current-file opening, native-chat coexistence or full Host restart. Evidence
persistence is scratch fixture JSON, not the production session store. The
fixture is a mechanism proof, not production storage/security code.

A production candidate is a plugin composition that keeps the official observer
in an isolated service realm, provides an owned-evidence/delegating service to
the normal native route consumers, and wires that provider instead of mounting
a duplicate root provider. This uses standard service composition, not
`ctx.set` on another plugin's service or method monkeypatching. The existing
Loader row would need configuration changes, not dsh source changes. That
configuration and compatibility must still be tested before adoption.

Capture ordering, ignored/non-Git coverage, bounded validated evidence storage
and aggregate restart retention remain implementation work. No original
acceptance criterion is marked complete.

## Combined real-Pi route probe

The [combined diagnostic fixture](2026-10-25-pi-change-route-integration.md) now
feeds real Pi RPC before/after evidence into a fixture-owned provider behind the
same stock routes. Ten calls over three turns produce accurate net overwrite,
revert and queued-create counts. Another Node process recreates services and
returns identical scratch-retained historical responses after today's file has
changed. Package suite: **180/186 passed, zero failures, six browser skips**.
This is not deployed adapter metadata mapping, production storage, Connection
authentication, UI or a full Host restart; those requirements remain open.

## Earlier rejected options (historical)

The owner rejected option 1 below after clarification that it meant a dsh
source change, not merely installing a plugin. Do not pursue that source change.
Option 2 has not been approved either. Re-evaluate plugin-only integration; the
absence of a writer on this particular service is not proof that every supported
plugin composition is impossible. The following options record the earlier
proposal, not implementation authorization:

1. **Keep the complete requirements.** Design a minimal native dsh public
   provider/registration and retained-evidence restore contract first, allowing
   the stock routes/UI to serve Pi evidence after restart. This is a proposed
   upstream capability addition, not authorization to patch installed packages,
   replace the global service, fork dsh or write into another repository.
2. **Stage per-tool diffs first.** Explicitly revise this slice to replayable
   per-tool diffs/counts and current-file preview links. Defer the native aggregate
   changed-files list and its restart guarantee to the service-integration slice.
   This is a scope change requiring owner agreement, not silent partial delivery
   of issue #9 as currently written.

The subsequent plugin-only probe above supersedes the assumption that these
were the only two choices. Neither a dsh source change nor reduced per-tool-only
scope was approved. Pi-owned execution, no guessed before-images, unchanged
permissions/recovery and no historical backfill remain requirements. No
independent worker or reviewer was launched for this executed probe.

## Original source-check scope and later boundaries

The original check covered declarations, service/HTTP implementations, upstream
docs, package versions and the local dirty-tree boundary. It ran no tests. The
later executed probe is recorded separately above. Neither phase sent model
prompts, mutated user workspaces, restarted the live Host or installed packages.
No live Pi/browser parity test was run. Earlier product-suite reports remain
historical. This document does not claim a completed implementation plan.
