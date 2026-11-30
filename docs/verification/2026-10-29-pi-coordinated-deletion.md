# Pi coordinated permanent deletion: isolated verification

> Path and surface note (2026-11-27): the package is `packages/pshermes-session-deletion/`
> (the `@pshermes/...` path below was never on disk), the browser half and the
> Client-shaped routes it describes are gone, and dsh's own Archive action is now the only
> trigger. See that package's `README.md` and `UPSTREAM.md` for the current surface.

## Delivery boundary

Local implementation only; not installed in the user's `pshermes-poc` profile,
not committed or published as a plugin release. The existing archived-session
**Delete conversation** UI is retained through the private local derivative
[`packages/pshermes-session-deletion`](../../packages/pshermes-session-deletion/README.md).
Its pinned upstream provenance is recorded in that package's `UPSTREAM.md`.
No dsh core source change or competing deletion UI is required.

Archive behavior is unchanged. Managed Pi permanent deletion includes its mapped
native JSONL, dsh display history/accounting/cache, retained change evidence and
pshermes mappings. Project files, Pi settings and credentials are outside scope.
Hermes-owned deletion is refused until its own coordinator exists. Native dsh
sessions otherwise retain the upstream plugin's behavior and limitations.

## Safety and retry boundaries

The adapter requires an archived, inactive target with verified native identity,
header version 3, canonical regular-file path and exclusive ownership. Pending
unknown outcomes, shared IDs or native paths, linked/junction paths and child
references/data are refused. Native child directories are checked again after
shutdown, immediately before unlink.

The managed runtime is reserved synchronously before an asynchronous journal
write can admit input. A warm Pi child must actually exit; transport closure or
a cancellation request alone is insufficient. A cold runtime is not started
merely for deletion. Failure to confirm exit preserves both histories and creates
no deletion intent.

The existing mapping storage gains an additive `deletions` table while retaining
schema version 1. The persisted intent survives removal of ordinary mapping/view
rows and prevents restoration or new mapping writes. Native removal precedes
display/evidence/mapping cleanup; an interrupted operation is not rolled back.
Its pending header remains in the plugin catalog for an explicit retry, including
after the display artifact has disappeared. Replaced file identities on retry
are refused. Removal events are published only on successful completion.

This is not proof of arbitrary extension worker termination: child-bearing
sessions are refused instead. Mixed Pi/descendant selections are refused before
removal; independent bulk roots remain non-transactional, as in upstream.

## Fresh verification

Installed dsh SDK/Host and Pi 1.4.0 were used with scratch storage and no inference.

### Coordinator, plugin and cross-process persistence: 43/43

```sh
PSHERMES_DSH_ENTRY='<installed dsh>/lib/bin.js' \
PSHERMES_PI_CLI='<installed pi>/dist/cli.js' \
node --test \
  packages/pshermes-session-deletion/test/host.test.mjs \
  packages/pshermes-hermes-adapter/test/pi-deletion.test.js \
  packages/pshermes-hermes-adapter/test/pi-deletion-persistence.test.js
```

All 43 tests passed, with zero failures and zero skips. Coverage includes:

- Owner-authenticated Connection routes; missing Pi coordinator and unsupported
  Hermes ownership fail closed.
- Identity, archive, running, pending, shared-path, version, junction and child
  refusals preserve both histories.
- A real temporary Pi RPC child exits before native/display deletion; no `prompt`
  or `new_session` request occurs.
- New input cannot enter while the intent write is suspended.
- A deliberately failed evidence cleanup leaves a durable intent after both
  histories are gone. A second process finds that target in the catalog and
  completes cleanup exactly once, preserving an unrelated file.
- A replacement native inode cannot be deleted through an old intent.

### Actual browser: 1/1

`test/client-browser.test.mjs` passed again (removed with the browser half)
after the final confirmation-text changes and a fresh disposable Host start.
The fixture is `test/fixtures/pi-deletion-web.mjs`; it seeds a synthetic archived
Pi session without inference, under an isolated `DSH_HOME`.

The existing menu and confirmation dialog:

- State that the mapped Pi transcript is included and project files are kept.
- Send exactly one authenticated deletion request for the fixture's exact ID.
- Remove native/display history, retained evidence, mapping/view and pending
  intent, and remove the sidebar row.
- Send no prompt request.

Screenshots are `before-delete.png` and `after-delete.png` in the private scratch
folder `C:/Users/eitab/AppData/Local/Temp/pshermes-delete-web-u6Ny6j`.
The user's existing conversations were not used as deletion targets.

### Command-output blocker resolved; related suite green

The earlier related run was **133/134**, failing the existing command-output
truncation regression. `src/pi-runtime.js` discarded output beyond 100,000 text
characters without recording that it had done so. It now appends an explicit
`Command output truncated` notice only when text is actually omitted. The content
cap is unchanged, ANSI formatting is stripped before counting, and later error
notifications still set the command's error outcome even when their text is omitted.
This changes retained command text, not native execution or canonical history.

The existing regression and a new single-notification boundary regression both
failed before the fix. The latter checks exactly 100,000 versus 100,001 visible
characters with ANSI formatting. All four focused command-result tests then passed.

Fresh plugin Host plus adapter Pi/deletion/persistence/mapping/conversations/Agent
run: **135 passed, zero failures, zero skips**. Log:
`C:/Users/eitab/AppData/Local/Temp/pshermes-command-truncation-related.log`.

A broader run covering all adapter and session-package tests plus the deletion
plugin Host tests reports **293 total, 284 passed, zero failures, 9 opt-in browser
skips**. The deletion browser check above is separate and was not rerun for this
runtime-only fix. The broader run used installed Pi 1.4.0's `dist/bundle/cli.js`:
the file-observer fixture reads its package version two directories above the
entrypoint, so `dist/cli.js` fails that fixture's preflight despite working for
Pi deletion tests. The initial wrong-entrypoint run failed 10 fixture preflights;
correcting the invocation, without editing fixtures, produced the result above.
Log: `C:/Users/eitab/AppData/Local/Temp/pshermes-command-truncation-all-bundle.log`.

This verifies the current local worktree, not live-profile installation or full
browser acceptance. Unrelated pre-existing local RPC and observer changes are
not approved for deployment by this command-output fix.

## Pre-deployment check: selective candidate, not installed

Comparing the actual `pshermes-poc` package with the repository confirmed that a
whole-tree copy would also install unrelated RPC record-cap/prompt-timeout removal
and file-change observer/presentation changes. The green worktree counts above
must not be attributed to a smaller selective deployment.

A scratch candidate was built from installed source, adding only:

- Full deletion changes in `src/agent.js`, `src/index.js`, `src/mapping.js` and the
  new `src/pi-deletion.js`.
- Deletion preparation/path retention and the output notice in `src/pi-runtime.js`.
- Actual-exit acknowledgement and idempotent close in `src/pi-rpc.js`.
- The private derivative deletion plugin's eight packaged files.

The installed `conversations.js` already matches the repository's deletion-aware
version. Adapter package/layer metadata also match. The existing RPC parser,
16,000,000-character guard and request timeouts are byte-identical in the candidate;
file observation and presentation remain at the installed baseline.

Candidate checks:

- Entrypoint imports and all six changed modules pass syntax checking.
- Deletion/owner/mapping/conversation/Agent tests pass **86/86** with real Pi and
  scratch dsh storage; focused command/output/exit tests pass **7/7**.
- The wider related comparison is **129/135**, not green. Six tests expect the
  deliberately excluded large-record, long-prompt and new diff-presentation
  behavior. All six failures were reproduced against unchanged installed source;
  they are retained limitations, not established regressions from this candidate.
- This candidate has not had a new browser run or full-Host activation check.
- Installed-source hashes remain unchanged, and the live coordinator is absent.

The private scratch folder is
`C:/Users/eitab/AppData/Local/Temp/pshermes-delete-candidate-qyL0I1`.
Its `manifest.json` records baseline/candidate hashes and validation boundaries;
`deletion-and-owners.log`, `command-and-exit.log`, `scoped-related-tests.log` and
`baseline-comparison.log` retain the runs. The pointer is
`C:/Users/eitab/AppData/Local/Temp/pshermes-delete-deploy-candidate.json`.
These temporary artifacts are not a permanent deployment location.

The deletion plugin is not a dependency of the live profile yet. Its adapter
currently points at the repository via a `file:` dependency: a package-manager
refresh must not silently reimport the whole dirty adapter while adding the
plugin. An approved selective rollout needs stable candidate packages, guarded
profile/lockfile updates, backups and a verified idle restart. No provider settings,
model routes, histories or live processes were changed by this preflight.

Deployment acceptance remains pending the owner's choice between the limited
candidate (retaining these existing behaviors) and a separate review of the broader
changes. No installation or real-history deletion is authorized by the preflight.

## Diagnostics and rollout limits

An active LSP/auxiliary check of the changed runtime and its test reported no
errors and four pre-existing style findings in the runtime. Both files pass
`node --check`, and `git diff --check` passes. These are changed-path checks,
not a repository-wide diagnostic-clean claim.

A fresh active LSP/auxiliary probe of the derivative's Client reported no current
`require`/`bulkIcon` unused-declaration findings; those old cached findings were
explicitly marked stale false positives. Existing style findings remain, other
file coverage was inconclusive, and Markdown analysis was unavailable. No
repository-wide diagnostic-clean claim is made.

During development, three adapter files were found hardlinked to the live
profile. Only those installed copies were restored to pre-task bytes with separate
inodes, preserving repository changes. Further Host tests used isolated storage.
Do not deploy by editing a linked profile in place or copying only an entrypoint:
the coordinator and its callers must be deployed together. Do not load both the
original deletion plugin and this derivative.

Live-profile installation, deletion of real histories, coordinated Hermes
deletion and broad native deletion hardening were deliberately not performed.
