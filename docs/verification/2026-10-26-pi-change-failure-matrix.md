# Pi production change observation: failure and limit matrix

Historical status (2026-10-26): verified incremental fixes; **Task 6 was not
complete**. Aggregate RPC size was a confirmed blocker at that checkpoint.

Current follow-up (PR #12, merged as `78fc1d5`): the adapter no longer caps
native RPC records at 16,000,000 characters. Optional evidence is budgeted
against the full encoded history, not just an individual call. The real-Pi
`multiple encoded writes keep native execution and full history usable with or
without observation` regression covers the old aggregate failure and
`get_entries` with and without observation. The blocker/TODO and test counts
below describe the historical checkpoint, not the merged runtime or a claim
that all other Task 6 acceptance gates are complete.

No existing conversation, owner workspace, profile configuration or credentials
were changed by these tests. The fixes in this report are repository changes,
not a deployment to the owner's profile.

## Seams and execution

- Production `src/pi-change-extension.js`, not the earlier diagnostic observer.
- Real pinned Pi 1.4.0 RPC, isolated config/session/workspace and deterministic
  scripted provider. `fetch` is forbidden and its counter is asserted zero.
- Filesystem-boundary fault injection in the fixture only: a capture read fails,
  or the real write completes immediately before native cancellation. The
  production tool definitions, mutation queue and native result/error handling
  remain in use.
- `pi-change-pipeline.test.js` connects real Pi events to `createPiRuntime`, the
  installed dsh `SessionStore` event validator/projection and `createPiChanges`.
  Its retained store is in memory and its flush is a stub; this is not an
  authenticated Host, browser or production-persistence proof.
- Store-reopen tests use the actual installed domain schemas with a fake backend.
  Prior Host restart evidence for the creation turn remains separate.

## Confirmed cases

| Case | Evidence |
| --- | --- |
| Create, overwrite, disjoint edit, repeated same-content write, revert | Production RPC records back exact before/after, per-call hunks and net-turn counts; native patch/firstChangedLine survive observation |
| Denied tool and failed edit | No applied diff; denial never reaches observed operations; original file remains unchanged |
| Directory write failure | Native error remains an error; capture reports not-regular without a successful-change card |
| Capture read failure | Native write still succeeds; unavailable reason is retained without content or guessed counts |
| Binary, invalid UTF-8, outside path and junction escape | No content evidence; native execution follows its existing policy; invalid UTF-8 currently uses capture-unavailable |
| Before/after larger than 1 MiB | Excluded with size-limit; native tool outcome is preserved |
| Exact 1 MiB sides and 8 MiB turn | Four verified two-sided writes fit; the fifth is turn-limit; budget resets on the next turn |
| Same-file parallel calls | Both calls start before the first ends, but native queue yields an ordered before/after chain and one net file |
| BOM/CRLF, no-final-newline edit, Unicode/spaced path | Applied content and literal paths survive production observation |
| Applied write then abort | Disk change is proven; native error stays true; partial flag reaches per-call and retained diff metadata |
| No-op / missing / excluded evidence | Runtime preserves generic Pi arguments so stock UI cannot invent whole-file additions from native-style write arguments |
| Newline-only write | No empty-hunk dereference, false addition card or poisoned pending marker |
| Partial outcome / unavailable evidence | Native text remains and gets a concise partial, unchanged or unavailable presentation notice |
| Excluded link in a path's turn chain | Entire net path is invalidated, before or after a verified link; unrelated verified paths remain available |
| Coverage and partial persistence | Optional coverage notes and partial flags survive schema validation/reopen; no event is created for an all-excluded/zero-net turn |

Coverage reasons for a mixed retained turn are internal evidence notes, not extra
fields on the stock summary response. When no aggregate is published, unavailable
reasons remain in the durable tool-result text. No bespoke viewer was added.

## Fixes and observed red/green tests

1. Native write argument conversion used to happen before the outcome was known.
   Stock dsh falls back to argument-derived additions even with missing/empty
   metadata. Conversion now happens at settlement, only for verified nonempty
   hunks, using the observed final path. Generic and Hermes projections retain
   their previous behavior.
2. A rejected link was previously skipped while earlier evidence for the same
   path was still called its net result. Any unknown link now invalidates that
   path's net chain; coverage notes preserve the exclusion reason.
3. Abort-after-write evidence lost its error/partial distinction. The observer,
   mapper and optional store fields now retain that distinction without changing
   the native error flag or clearing an uncertain outcome.
4. A newline-only write has no line-count hunk; the new conversion path's empty
   hunk dereference was caught by a failing runtime regression and guarded.
5. Raw byte caps do not bound JSON escaping. The tool-result hook budgets the
   encoded result plus originating input and envelope headroom, omitting only
   evidence text with rpc-limit when necessary. The original native result is
   not truncated. The fixture verifies that the actual aggregate event fits in
   the single-call case.

The escaped edit uses 384 KiB sides. Its native result plus originating call fit
under 16,000,000 characters, while adding evidence would exceed the aggregate
limit. A private negative control removes only this guard from a temporary copy
of the observer: one edit is applied, then RPC closes with `exceeds display
limit`, with no retry. With the guard, the same fixture succeeds, records the
exclusion and keeps the native transport healthy. An earlier 512 KiB attempt
also overflowed the native baseline, so it was not used as proof of this fix.

## Historical blocker: multiple calls in one aggregate RPC

Private A/B probe: `%TEMP%/pshermes-rpc-batch-check.mjs`, using fixture scenario
`encoded-batch` in two independent disposable children:

1. Without the observer, two writes of 1 MiB control-character text complete;
   native results succeed and the RPC transport stays healthy.
2. With the production observer, the same writes apply, but the combined
   `agent_end.messages` record exceeds the existing RPC limit. Both individual
   calls are within the approved side cap. The second call's evidence exclusion
   cannot retract metadata already retained on the first message.

This is **not fixed** by the per-call guard. Do not increase the approved limit,
clear pending, resend the already-applied writes, suppress native outcomes or
claim that all encoded boundaries pass. A supported bounded evidence/transport
mechanism is needed. Full-history `get_entries` accumulation is also not covered.
The known requirement is recorded as a visible test TODO; Task 6 remains open.

## Historical checkpoint verification

Installed dsh/Pi opt-ins, full adapter suite: **222 tests, 213 passed, 0 failed,
8 opt-in skips, 1 explicit TODO**, about 29.3 seconds. The TODO is the aggregate
RPC blocker, not a passing assertion. The eight skips retain their earlier
browser/question boundaries; no browser test was rerun in this checkpoint.
The actual observed failure is preserved by the private A/B probe above.

All changed JavaScript/module files pass `node --check`; `git diff --check`
passes. Active diagnostics checked 12 files: 4 confirmed clean, 3 inconclusive,
5 with findings. Findings include style hints/warnings and an existing
assignment-body ast-grep error in `pi-change-evidence.js`; they are not a clean
LSP result and were not used to justify unrelated refactoring.

Other open gates: real browser regression after these mapper changes, live native
dsh aggregate delegation, hostile filesystem races/custom-tool compatibility,
crash-safe store-before-announcement publication and final independent review.

## Standard RPC controls check (read-only follow-up)

The pinned Pi 1.4.0 CLI/RPC has **no standard event-selection or suppression
option**. Checked the offline built-in `--help`, complete CLI/RPC-command docs,
command types, and the actual RPC implementation. No product code was changed.

Sources under the installed `@earendil-works/pi-coding-agent` package:

- `dist/modes/rpc/rpc-mode.js:265-266`: every subscribed session event is sent
  through `output(toJsonEvent(event))`, without an event-selection condition.
- `dist/modes/json-event.js:16-30`: only `message_update` is compacted; other
  events, including `agent_end`, are returned unchanged.
- `dist/modes/rpc/rpc-types.d.ts:14-140` and `docs/cli.md`: no command/option
  selects or suppresses outgoing event types. Built-in `--help` agrees.
- `docs/rpc-commands.md:689-717` and
  `dist/modes/rpc/rpc-mode.js:503-513`: `get_entries` supports a `since` cursor,
  but no page/byte limit. It returns all entries after the cursor in one response.
  The cursor does not solve a large newly appended batch or full cold-start
  history verification by itself.

A receiver-side event listener filter is not producer-side suppression: the
large JSON record is still serialized and transmitted. Settings alone therefore
do not solve this blocker. No new transport/storage mechanism, limit increase,
fixture prompt, owner-session action or deployment was performed for this check;
the earlier runtime test results were not rerun.
