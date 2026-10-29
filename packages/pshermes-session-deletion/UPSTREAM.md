# Upstream provenance

- Repository: https://github.com/Lzcdebear/pshermes-session-deletion
- Commit: `68e16871573be29b23cd6b598a7d006c1e6b13cb`
- Upstream version: `0.5.3`
- License: MIT — upstream copyright retained in `LICENSE`, changes noted in `NOTICE.md`.

This is a private local copy, not a fork, publication or redistribution. No
upstream issue or PR was opened for these changes.

## What this copy keeps

- `host.js`: session artifact removal, workspace accounting, projection
  checkpoint cleanup, descendant lineage walk and the `api-session/removed`
  announcement, reached through the Host's owner-authenticated
  `connection.fetch` instead of raw web server routes.
- `cordis.patch.yml`, `icon.svg` and the Host test suite.

## What this copy changes

- The Client half is gone: no delete menu item, dialog or bulk button. dsh's
  own **Archive** action is the only trigger, so an ordinary conversation keeps
  dsh's archive behaviour and an archived managed Pi view is removed.
- The archive hook mounts only after `workspaceRegistry` and
  `pshermesSessionDeletion` exist, and logs a warning instead of failing the
  archive when cleanup is refused.
- A managed Pi target is delegated to this repository's awaited
  `pshermesSessionDeletion.remove(id, removeDisplay)` coordinator before any
  native dsh cleanup. It fails closed without that coordinator, for mixed
  Pi/descendant selections, and for unsupported Hermes ownership.
- Pi display cleanup is strict and completion is announced by the coordinator.
- Routes use the `/api/pshermes/session-deletion/` prefix.

Native dsh deletion otherwise retains upstream behaviour and its limits. A
future upstream update must recheck the handler adaptation, archive-hook
ordering, bundle name and the JSONL backend's pinned `locate(header)` hook.
