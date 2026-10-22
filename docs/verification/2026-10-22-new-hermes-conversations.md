# New Hermes conversations from the WebUI (2026-10-22)

**71 tests pass** (including the installed-SDK storage tests). The standard
native **New Session** still creates dsh conversations; a new sidebar action,
**「＋ 新しい Hermes 会話」**, creates and opens a Hermes-owned conversation.

## What was built

- `packages/pshermes-session/src/index.js` exposes `publishSession` through the
  `pshermesSessions` service, so a view is created with the same writer,
  persistence, publication and workspace-attachment path as the original owner.
  `apply` keeps its previous behavior.
- `src/conversations.js` registers the owner-only exact route
  `POST /api/pshermes/hermes/sessions` on the existing authenticated `/api`
  carrier. It accepts only an optional `workspaceId`, mints
  `session-pshermes-hermes-<uuid>`, records the view directory, publishes the
  view with the reserved `pshermes-hermes-owned` preset, and registers that
  conversation's Agent. It never reuses a native dsh blank and never reads a
  caller-supplied session ID, directory or preset.
- On plugin load it reopens every indexed view whose log still exists. Deleted
  logs and ordinary dsh sessions are skipped; nothing is re-published blindly.
- `src/shared-backend.js` gives all conversations one backend. A turn cannot
  stop it; only plugin teardown releases a backend pshermes started, and a
  disappearing external owner is reported instead of replaced.
- `src/client.js` registers the sidebar action through
  `ctx.slots.inject('sidebar.footer.action')` and the `dsh.client` manifest. It
  posts to that route, refreshes the native session list, then calls the native
  `uiWorkspace.openSession` — no custom composer, Chat view or navigation.
- The Session Index keeps v1. Adding the `views` table is additive: the pinned
  `dsh-storage-json` backend rejects any version difference outright, so a
  version bump (even with `compatibleVersions`) makes an existing store
  unreadable. A regression test now pins that behavior.

## Actual checks

| Check | Result |
| --- | --- |
| Decision | **Pass.** One click produced `session-pshermes-hermes-8fc91e93…`, immediately selected and labeled `pshermes-hermes-owned`. |
| First Hermes reply | **Pass.** `Reply with only HERMES-NEW-OK` → exactly `HERMES-NEW-OK`, 1 turn. |
| Independence | **Pass.** A second click produced `session-pshermes-hermes-85396977…`. Asking for the earlier marker returned `NO-MARKER`. |
| Stored identity | **Pass.** Index held two views and two different stored IDs (`20261022_222626_16967d`, `20261022_222648_966f27`), both `pending:false`. |
| Restore after Host restart | **Pass.** Host PID changed `3916` → `12656`; both rows reappeared from the index, and a follow-up without repeating the marker returned `HERMES-NEW-OK` (native resume, not cached text). |
| Ordinary dsh unchanged | **Pass.** Native **New session** created `session-87ad1487…` without the Hermes preset and answered `CREATE-DSH-OK`. |
| Route refusals | **Pass (tests).** Non-JSON → 415, invalid JSON → 400, and unknown/removed workspace, non-string or blank ids, and any extra field (`sessionId`, `cwd`) → 400 before publication. |

Real providers were used, so these checks consumed model quota. No unrelated
conversation, credential or global Hermes setting was changed, and no global
Hermes stop command was used.

## Limits

Only the owner principal reaches exact fetch routes (the shared carrier answers
403 for every other principal); this was not re-tested live with a second user.
Creation does one `session.create`-free publish plus Agent mount; it does not
probe whether Hermes itself can accept a turn, so a broken backend surfaces when
the first prompt fails, not at creation. The action posts `workspaceId` from the
currently selected session and otherwise falls back to the plugin's configured
directory; there is no workspace picker of its own — the native **New Session**
flow still owns that choice. Duplicate view rows for one conversation are
prevented by the index, not by a UI lock, so two simultaneous clicks can still
create two distinct conversations (each correct, each independent).

Not covered here: the Harness selector as a per-session control (#2/#3), model
and permission display parity, planning/approval surfaces, unload/HMR with live
work, and Hermes-to-Pi/dsh delegation (#5/#6). Reserved-preset cold activation
protection still relies on the owner plugin being loaded.

## Reproduce

```bash
PSHERMES_DSH_ENTRY='C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js' \
  node --test packages/*/test/*.test.js
```

Then, with the `pshermes-poc` profile reinstalled
(`dsh plugin --profile pshermes-poc remove/add @pshermes/hermes-adapter`),
click **＋ 新しい Hermes 会話** in the sidebar footer.
