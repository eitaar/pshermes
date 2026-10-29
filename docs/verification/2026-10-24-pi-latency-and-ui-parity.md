# Pi startup latency and native dsh UI gaps

Measured: 2026-10-24T23:23:48Z. Scope: diagnosis only; no runtime behavior changes.

## Resolution from the owner

After this measurement, the owner independently tested the perceived pre-response
delay and confirmed **jev-skill-router filtering** as its cause, then declared
the latency issue resolved. This is owner-reported confirmation; the probe below
did not perform a router-enabled/disabled comparison. Its cold/warm measurements
remain valid only for their stated boundaries, not as a competing root-cause
claim. Latency optimization is not an open next-stage task.

## Read-only comparison of the user's workspace

Workspace: `testtttttt`.

- Native dsh: `session-pshermes-model-34274e0f-1cea-417a-a007-7d74e732d146`.
- Pi: `session-pshermes-pi-5f55de1a-8dec-4f2e-90b1-227090211f0b`.

Both existing conversations were inspected without sending, editing, replaying,
changing effort, or restarting their runtimes. Browser inspection used the native
Chat and Trajectory tabs; no user message contents are reproduced here.

Observed differences:

| Feature | Native dsh | Pi-owned cached view |
| --- | --- | --- |
| Trajectory initial prompt/context | SYSTEM plus runtime context, skill catalog, explicit skill and time injections | Explicit skill-invocation context is visible; no initial SYSTEM node or corresponding runtime/catalog/time records |
| File changes | Tool summaries and turn card with per-file +/− counts | File path and tool result text, but no equivalent turn change summary |
| File deliverables | Explicit present-files tool produces clickable sidebar previews | No equivalent delivery record/card in this conversation |
| Usage | Per-turn tokens, total tokens/cache and throughput | Turn and step counts; equivalent usage presentation absent |

This is incomplete event/metadata projection, not evidence that the stock dsh
client cannot render the richer information for another runtime.

## Source-level explanation

- `src/pi-runtime.js:286-310` handles custom messages as command-output text,
  assistant text/reasoning, and tool lifecycle events. Tool completion retains
  `isError` and text content, dropping the native result's `details`.
- `src/projection.js:41-65` records generic tool call/result events. It does not
  attach result `meta` or emit file-delivery/workspace-change events.
- Installed `dsh-session/lib/types/types.d.ts:366-391` describes tool-private
  result `meta` used to reproduce contextual diff cards after replay.
- Installed `dsh-tools/lib/types/presentation.d.ts` defines pending/completed
  `diffs`, follow-along file `locations`, and tool presentation contracts.
- Installed `dsh-workspace-changes/lib/index.js` tracks before/after file state
  and appends `workspace/changes`; `dsh-tool-present/lib/index.js` produces an
  explicit deliverable event. A generic textual tool result is not that evidence.
- Installed Pi `dist/core/tools/edit.js:137` returns `details.diff`, `patch` and
  `firstChangedLine`. Pi `write.js:51` returns no `details` before-image. The
  inspected Pi session has two `write` results with no details, not `edit` calls.
  Accurate historical overwrite diffs cannot be reconstructed from current file
  contents alone; any bridge must distinguish known changes from unavailable
  before-images rather than invent line counts.

Installed dsh package paths above are under
`%APPDATA%/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/`.
Installed Pi paths are under
`~/.pi/agent/install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent/`.

A complete Trajectory view must report Pi's actual model input/context, not copy
dsh's native runtime policy, tool list or context and claim Pi used it. Whether
all extension-time context transformations are exposed sufficiently by the
current Pi RPC requires a separate contract check.

## Latency method

A dedicated new native Pi session used the same cwd/model/provider/effort as the
user's Pi view, with two harmless no-tool short-answer prompts. Neither prompt
was sent to either existing user conversation. The adapter's real
`createPiRuntime` and `startPi` implementations ran unchanged. A temporary probe
wrapped the native client's requests and event subscription and recorded event
names and elapsed times, never prompt bodies, credentials or native payloads.

- Model: `zai-org/GLM-5.3-Flash`.
- Provider: `custom-river-ai`.
- Configured effort: `off`.
- Native measurement session: `7592c196-0160-4839-bdb1-211588babf23`.
- Probe: `%TEMP%/pshermes-pi-stage-latency.mjs`.
- Timing-only artifact: `%TEMP%/pshermes-pi-stage-latency.json`.
- Display Session/Session Index were **in-memory fixtures**, not real disk
  persistence. Browser/network rendering was not included. The actual native Pi
  still used its normal session persistence and installed extensions.

## Results

Times start at the adapter's `submit()` invocation, not at a browser click.
Each column is one sample, not a latency distribution.

| Milestone | First submit, cold child | Second submit, same warm child |
| --- | ---: | ---: |
| First `get_state` request duration | 20,070 ms | 2.5 ms |
| Adapter dispatches native `prompt` | 20,260 ms | 8.1 ms |
| `prompt` request acceptance duration | 688 ms | 659 ms |
| First native reasoning delta | 22,185 ms | 1,470 ms |
| First native body-text delta | 22,707 ms | 1,950 ms |
| First projected body-text delta | 22,707 ms | 1,950 ms |
| Submit completes | 22,860 ms | 2,003 ms |

The cold child's process spawn returned in about 14 ms, but its first state
response took another 20 seconds. This locates the large first-use delay in Pi
readiness (including its normal initialization/extensions/session setup), not
process creation itself. This probe does not separate each initializer.

In the warm sample, state/history preflight and local admission took about 8 ms;
`get_entries` took 3.5 ms. Native prompt acceptance took about 0.66 seconds and
text arrived about 1.94 seconds after dispatch. The split among Pi input hooks,
provider transport, prefill and generation was not measured. Native delta to
projection was under 1 ms here, with fixture persistence, not a browser TTFT.

`readSettings()` already starts Pi in the background on opening an owned view
(`src/pi-runtime.js:149-157`). Thus the full cold delay applies when sending
before readiness or after a child/Host must start; it is **not** a claim of a
20-second overhead on every message. Sending in an already-ready view uses the
warm path. Long-history hashing/transfer and actual display-storage costs remain
unmeasured by this small fresh-session probe.

The dsh conversation uses a different model. Its apparent speed is not a
controlled harness-overhead comparison. No speed improvement is claimed and no
readiness/history/no-retry guard was removed.

## Follow-up boundaries

1. Preserve and translate real Pi tool result metadata into dsh's standard
   presentation/file-change contracts, including restart persistence and errors.
2. Add native file preview/delivery records only from verified file evidence;
   do not treat every path in assistant prose as an artifact or a successful edit.
3. Determine which exact Pi system/context snapshots can be observed without
   guessing or exposing internal extension state, then project those honestly.
4. Keep the latency issue resolved. Reopen performance work only for a new
   reproducible symptom, retaining canonical-history validation and explicit
   unknown-outcome handling.

No files in `testtttttt` were modified. The previous skill-preview implementation
remains a separate uncommitted change; this diagnosis does not implement the
additional parity features.
