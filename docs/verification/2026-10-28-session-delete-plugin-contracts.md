# Existing session-delete plugin: integration contracts

## Source inspected

Owner identified `https://github.com/Lzcdebear/better-dsh-session-deletetool` as
the deletion UI they remembered. The feature is a plugin, not default dsh.
Inspected commit `68e16871573be29b23cd6b598a7d006c1e6b13cb`, package version
`0.5.3`. Source was downloaded to a private temporary directory for reading;
it was not installed or executed, and no conversation was deleted.

## Reusable behavior

- `client.js:1455` registers **Delete conversation** in
  `sidebar.workspaces.session.menu.item`, with confirmation dialogs and a bulk UI.
  Unlike the proposed pshermes behavior, upstream allows unarchived targets too.
- `host.js:581` gathers and validates a descendant selection before deletion,
  asks `workspace/session-activity`, and removes deepest selected descendants
  before their parent.
- `host.js:675` uses the pinned JSONL backend's `locate(header)` to remove the
  artifact directory, detaches workspace membership/archive/pins, drops the
  projection checkpoint and emits `api-session/removed`.
- Its routes are `/better-dsh-session-deletetool/{inspect,delete,catalog,delete-batch}`.
  Deletion is implemented outside the abstract SessionPersistence API. No dsh
  core modification is inherently required to follow this pattern.

## Gaps for the approved Pi requirements

1. **No native Pi coordination.** No `pshermes_pi` mappings, native Pi transcript,
   or retained `pshermes_pi_changes` evidence is removed.
2. **No awaited external-runtime deletion hook.** The production exports are
   `inject` and `apply` (plus test-gated helpers). `api-session/removed` is a
   notification *after* filesystem removal, not an awaited preflight/transaction
   hook. A listener there cannot prevent deletion or provide the required
   native-first ordering.
3. **Stop requests are not verified termination.** At `host.js:1242`,
   `stopSessionActivity` converts unavailable stop dispatch or a rejected stop
   into warnings; `deleteSession` then proceeds. It does not await the Pi child
   exiting or recheck activity. This conflicts with ADR-0129's refusal when
   children cannot be confirmed inactive.
4. **Partial completion is not journaled.** `removeSession` removes the directory
   before workspace/cache cleanup. Some cleanup failures become warnings.
   A later request requires the original `persistence.stat` to succeed, so the
   ordinary entry cannot resume a partially completed deletion after the root
   artifact disappears. No persistent deletion intent was found.
5. **Live objects are retained.** Upstream intentionally permits removing files
   while Session/Agent objects remain live. Pshermes must instead retire its
   Pi runtime/publication and prevent lazy reopening while deletion is pending.

## Recommended implementation boundary

Reuse the existing menu/dialog and dsh cleanup implementation through a pinned
fork or an upstream extension, rather than copying its roughly 3,000 lines or
adding a second competing deletion UI. Add awaited owner preparation/removal
hooks before any artifacts are deleted, including whole-selection preflight.
Pshermes would supply the Pi identity/shared-reference checks, confirmed child
shutdown, durable intent and retry path, and native-first deletion. Ordinary
native dsh behavior must remain separate from Pi's stricter policy.

Installing the unmodified plugin is not a complete or verified Pi deletion
implementation. Whether to maintain a fork or request upstream hooks remains
an implementation decision; no external repository was changed or published.

## Verification boundary

This is a source inspection, not a completed security review, test result,
installed compatibility check or live deletion proof. The temporary tests
shipped with upstream were read only in part and were not run. Existing user
histories and profile configuration were untouched.
