# Model-driven lifecycle checkpoint — 2026-10-23

## Scope and checkpoint

The owner approved committing the working model/effort UI and checking everyday
lifecycle behavior before adding more features. Delegation and TTFT work remain
deferred.

Implementation checkpoint: **`54aabb3`** (`feat(adapter): route models through
native selectors with session effort controls`). The pre-commit check also
caught one native-operation omission: explicit `clearPreviousDraft: true` must
bypass the pshermes default wrapper, just like explicit preset/prompt requests.
Its regression was red before the one-condition fix and passed afterward.
ADR-0136 was corrected to describe the current New Session default and native
single-seat priority election accurately.

The complete installed-SDK and real-browser suite passed **117/117**, zero skips,
both before the implementation commit and after the lifecycle smoke below.
Syntax and diff checks passed (LF/CRLF warnings only). Two latest active LSP
probes reported no diagnostics but timed out; this is **not confirmed LSP clean**.

## Live setup and boundaries

- Same owned `pshermes-poc` overlay and installed adapter, with native dsh factory
  unchanged. Worktree/installed client bytes were synchronized before testing.
- Dedicated **new** pshermes conversations were used for this run, not user chats
  or earlier marker fixtures. Native New Session created the dsh view; choosing
  solar through stock ModelSelect created the separate Hermes-owned view.
- Mapped dsh model: `deepseek-ai/DeepSeek-V4.1-Flash-1017`, provider `river`.
  Mapped Hermes model: `upstage/solar-mini4:free`, provider `nous`.
- Both efforts were set to **High** through stock ModelSelect before inference.
- Six intentionally submitted prompts total, three per conversation: a short
  first reply, a longer response stopped after its first visible marker, and
  one post-restart response. Every prompt requested no tools. These consume
  provider quota; no unknown-outcome request was retried or replayed.
- The real Stop generating button was clicked by a bounded DOM observer only
  after an assistant paragraph began with the requested marker. The prompt
  contained marker fragments, not that contiguous prefix, so user text could
  not satisfy the output predicate. The observer was removed after settlement.
- Before Host replacement, the Host list reported no running sessions and the
  Hermes index reported a settled outcome (`pending: false`). PID and command
  line were checked for the exact owned overlay/profile before stopping it.
  Only the Host was replaced (**28612 → 30688**); the external native Hermes
  owner was not targeted, and no global Hermes stop command was used.

## Results

| Check | dsh | Hermes |
| --- | --- | --- |
| Dedicated display ID | `session-pshermes-model-1c42fa20-e949-4788-a9cb-413c6cb7d478` | `session-pshermes-model-08b4f665-fcfc-4e08-9fe6-911d6b1d2fb7` |
| First actual model reply | `LIFE-DSH-CFEF41CA` | `LIFE-HERMES-CFEF41CA` |
| Standard Stop | Clicked after visible prefix; partial body retained, Stopped, no Failed | Clicked after visible prefix; partial body retained, Stopped, no Failed |
| Browser reload after Stop | Preserved through later Host replacement | Partial text and Stopped confirmed before Host replacement as well |
| Host restart | Same display ID, High selector and old stopped body | Same display ID, High selector and old stopped body |
| Post-restart inference | Fresh `LIFE-DSH-AFTER-CFEF41CA` reply | Recalled the first marker exactly without including it in the follow-up prompt |
| Native conversation identity | Existing native dsh log continued | Stored ID **`20261023_161223_d2c863`** unchanged; `pending: false` |
| Durable relationship validation | Native V4 validator passed | Native V4 validator passed |
| Final turn endings | `completed`, `aborted`, `completed` | `completed`, `aborted`, `completed` |

Hermes's owner settings GET confirmed the selected solar model and
`reasoningEffort: high` after replacement. The view index retained the same
override. A hash of global Hermes configuration before/after the restart and
follow-up was identical; no global Hermes setting was changed by this check.

Native dsh selection saves a global default, as its standard picker normally
does. The test captured the prior default before selecting High and restored
it afterward; the Host catalog again reported provider `river`, the same
DeepSeek model and no explicit reasoning effort. Only the dedicated test
conversation's selected setting was touched; no old user history was moved.

## Durable evidence, not cached-text success

Both zstd logs were decoded across **all concatenated frames**, not merely the
first frame. `restoreReleasedV4Artifact` from the installed dsh SDK accepted
the header and every stored event. The checks asserted:

- exactly three intentional submissions (`user/message` with
  `data.source.kind === 'user'`), rather than counting native dsh's additional
  instruction/runtime/time-context messages as user submissions;
- exactly three balanced turn endings in the order shown above;
- an interrupted `assistant/message` whose **`data.message.content`** preserves
  the stopped prefix;
- the **latest persisted assistant reply**, not any earlier matching DOM
  paragraph, equals the expected post-restart answer;
- the Hermes header still carries `pshermes-hermes-owned`, with the same stored
  native ID and a settled index entry.

The final-reply check matters especially for recall: an earlier cached paragraph
already contains the expected marker and by itself cannot prove a new response.
The new completed third turn and its final persisted reply establish actual
post-restart inference here. No prompt was repeated to obtain this evidence.

Temporary driver and compact results are under `%TEMP%/pshermes-lifecycle-*`;
no debug driver is part of the app. Authentication URLs, credentials, complete
native payloads and global configuration contents are not recorded here.

## Remaining limits

This verifies an **idle Host replacement**, not a crash during active submission,
provider outage, external-owner restart, every plugin HMR/unload case, or every
effort/provider combination. `session.history` remains a display projection,
not a complete native-transcript digest; its existing conservative reconciliation
limits still apply. Reasoning controls do not enforce approval policy. The
ordinary regression suite does not automatically send inference requests.
No delegation implementation, additional speed optimization or remote push was
performed for this checkpoint.
