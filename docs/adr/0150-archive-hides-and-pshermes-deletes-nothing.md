---
status: accepted
---

# ADR-0150: archive hides a conversation, and pshermes deletes nothing

Status: accepted (2026-11-29)

## Context

dsh can only archive a conversation: `ctx.workspaceRegistry.archiveSession()` hides a Session
from the sidebar and keeps every artifact, and `@deepseek-ai/dsh-session-persistence-jsonl`
states that nothing deletes session files. pshermes carried a fork of a third-party deletion
plugin that reinterpreted that action for one class of session: archiving a managed Pi view
was supposed to remove the Pi transcript, the dsh artifact directory, its workspace accounts
and its projection checkpoint. Its README said so, and the product shipped that promise.

A live check against a real Host showed the promise could not be kept. An archive of a
pshermes Pi conversation returned success (`workspace/archiveSession`, `stopActivity: true`)
while the artifact directory survived and the view stayed listed, and a second run after a
simulated crash could not even find the view to delete it. The failure was silent by design:
the hook logs `archived Pi cleanup failed: …` and returns, because the archive is already
durable and rethrowing would break it.

Two shapes of the defect were already visible in the code. Deletion ran after the archive, so
every failure left an "archived but not deleted" conversation with no retry entry in the UI.
And a conversation whose log the Host refuses to decode — the state a crash mid-turn leaves
behind — was unreachable for the deletion coordinator altogether.

## Decisions

1. **Archive means what it means in dsh: hide, keep everything.** pshermes no longer
   reinterprets the action for any session class.
2. **The product makes no deletion promise.** `packages/pshermes-session-deletion`, the
   adapter's `pi-deletion` coordinator, the `pshermesSessionDeletion` service and their tests
   are deleted rather than repaired. A promise that fails silently is worse than an absent
   feature, and both READMEs now say that removing a transcript is a manual act.
3. **The command is not resurrected without the rest of the machinery.** A future permanent
   delete has to be an explicit action with its own confirmation, reachable when the Session's
   log is unreadable, and it must not ride on archive.

## Consequences

- Archiving any conversation, dsh's or a harness's, leaves its artifacts on disk. Users who
  need a transcript gone remove it themselves; the READMEs say so in both languages.
- The adapter is about 100 source lines and 360 test lines smaller, and one whole package is
  gone (`−1,063` lines across 18 files in `4b656e2`).
- The two defects the live check exposed — the unkept promise, and an unreadable log blocking
  every route — resolve differently: the first disappears with the feature, and the second is
  fixed by reporting the unreadable view and skipping it (`8eed7e5`).
- A crash that leaves one Session log undecodable can still strand that one conversation: it
  is reported as an unreadable view and cannot be discarded from the UI. That is tracked as a
  known limitation, not as accepted behaviour.
