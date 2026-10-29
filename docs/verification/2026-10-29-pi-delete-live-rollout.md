# Pi coordinated deletion: live limited rollout

Date: 2026-10-29. Profile: `pshermes-poc`. Scope: deletion menu + command-output notice only.

## Installed

- Release: `C:/Users/eitab/.dsh/local-packages/pi-delete-3ebcd85deace` (immutable local packages).
- Adapter: deletion ownership/coordinator, exit acknowledgement, output-truncation notice.
  Installed RPC record cap, prompt timeouts and file-change presentation remain at the
  previous baseline (byte-identical where unchanged).
- Plugin: private derivative `better-dsh-session-deletetool@0.5.3-pshermes.1`, one bundle entry.
- Profile dependencies now point at the frozen release for adapter, session and router,
  so a package refresh cannot reimport the dirty repository.

## Verified before/after restart

- Offline install and `--dump-config` composition succeeded in a scratch DSH_HOME first.
- Fresh scoped tests: deletion/owner/mapping/conversations/Agent **86/86**;
  command/output/exit **7/7**. Zero skips.
- No session reported `running` immediately before stopping the previous Host.
- Installed adapter bytes match the release; no repository hardlink; overrides untouched.
- Updated Host (PID 7224, http://127.0.0.1:63679): bootstrap 303, HTML 200,
  wordmark 200, `/api/better-dsh-session-deletetool/catalog` 200 authenticated and
  **401 unauthenticated**; zero activation failures.
- Existing sidebar session menu now lists **Delete conversation**; its confirmation
  states that Pi-owned deletion also removes the mapped Pi transcript, retained change
  evidence and pshermes mapping, while project files are kept. Cancel closed the
  dialog and the menu was not acted on.

## Revision: Archive is the only trigger (2026-10-29)

The separate `Delete conversation` menu item and the bulk-delete button are removed, and the
plugin's Client half is deleted. dsh's own **Archive session** now decides ownership: an
ordinary conversation keeps the stock archive behaviour, and archiving a managed Pi view
immediately removes its Pi transcript, retained change evidence and pshermes mapping
(project files kept). The hook mounts after `workspaceRegistry` and
`pshermesSessionDeletion` exist, wraps `archiveSession`, and logs a warning rather than
failing the archive when cleanup is refused, leaving a retryable intent.

Also fixed in the same restart: the profile patch layer had no `modelRoutes`, so every New
session answered *Choose a configured model and an available workspace*. It now routes the
native default `deepseek-ai/DeepSeek-V4.1-Flash-1017` to dsh/river and
`zai-org/GLM-5.3-Flash` to Pi/custom-river-ai.

Verified: `/api/pshermes/models` lists both routes; a native-default creation returns 201;
the session menu shows Pin/Rename/Fork/**Archive**/Copy Session ID with no Delete item; the
bulk button is absent; archiving a real temporary Pi view
(`session-pshermes-model-pi-66c522fa…`) left it unstored and open-free. Plugin Host tests
pass 25/25.

## Owner live test (2026-10-29)

An earlier archive appeared to be undone by dsh's Undo. Cause: that Pi view had no recorded
native path, so the coordinator refused ("verify its native history path") and only a warning
was logged; the archive stayed valid and Undo restored the row. `src/pi-deletion.js` now
locates the single transcript named after the mapped native session when the path was never
recorded, still verifying header id/version/cwd/dev/ino, and refuses when there is no unique
candidate. Two regressions cover both directions (suite 20/20).

The owner re-tested after the restart and approved the deploy **LGTM**.

## Deliberately not verified / not done

- No conversation was actually deleted; the live deletion path is exercised only by the
  isolated fixtures. Real-history deletion still requires an explicit owner action.
- Six broader adapter tests still fail because they expect the excluded RPC
  large-record, long-prompt and new diff-presentation behavior; each was reproduced on
  the unchanged installed baseline. They are retained limitations, not fixed here.
- Coordinated Hermes deletion remains unsupported (HTTP 409); native dsh deletion keeps
  upstream's limitations.

## Recovery

`C:/Users/eitab/.dsh/local-packages/pi-delete-3ebcd85deace/backup-profile` is a full pre-change profile copy; `backup-storages` holds the
pre-change pshermes storage files; `deployment.json` records hashes, phases and the live
owner. Restoring means copying those bytes back and restarting, after confirming no work
is running.
