# Dashboard slice verification and handoff (2026-11-17)

Task 14 of the [dashboard plan](../superpowers/plans/2026-11-16-pshermes-webui-dashboard.md).
Source checkpoint: `3c499f5` (`fix: age the snapshot confirmation with the snapshot`).
Verification ran on Windows with Node `v24.20.0`. No source, tests, fixtures or installed
profiles were edited for this task.

## Full suites

Both commands completed with exit 0, without retries, changed assertions or additional
native/browser opt-ins:

```text
cd packages/pshermes-hermes-adapter && node --test
 tests 918
 suites 0
 pass 760
 fail 0
 cancelled 0
 skipped 158
 todo 0
 duration_ms 53236.9505

cd packages/pshermes-session && node --test
 tests 11
 suites 0
 pass 11
 fail 0
 cancelled 0
 skipped 0
 todo 0
 duration_ms 190.6548
```

The adapter totals exactly match the task's baseline, including all 158 skips; the skip
count did not change. Native and browser opt-ins were not enabled.
`PSHERMES_CODEX_CONTRACT`, `PSHERMES_DSH_ENTRY`, `PSHERMES_PI_CLI`,
`PSHERMES_HERMES_PYTHON`, `PSHERMES_AGENT_BROWSER_ENTRY` and
`PSHERMES_BROWSER_SESSION` were unset. Skips are not passes.
The captured command output is retained locally at `/tmp/pshermes-task14-adapter.tap`
and `/tmp/pshermes-task14-session.tap` in the verification shell; these temporary logs
are not committed artifacts.

Passing coverage includes the mocked component/route checks in `test/client.test.js`
and dashboard service, registry, hold and apply-engine tests. The service tests exercised
provider/secret persistence without readback, model mutations/defaults, registry repair,
auth generation conflicts and redaction. These are not installed-Host browser checks.
In `test/client-browser.test.js`, the dashboard scenario is inside `if (entry && session)`:
with both browser opt-ins unset it is not registered at all, rather than counted among
the 158 skips. The other opt-in browser cases did not run.

## Browser acceptance did not run

The missing precondition is an existing runnable disposable dsh profile setup with a
fake auth store for the dashboard, together with an authenticated isolated browser
session. No such setup was found in the timeboxed inspection. `agent-browser` is on
PATH and its installed package is `0.38.1`; the gap is not evidence that a browser
executable is absent. The test runner's `PSHERMES_AGENT_BROWSER_ENTRY` and
`PSHERMES_BROWSER_SESSION` are unset.

The required [diagnostics record](2026-11-15-diagnostics.md), the recent
[Pi context record](2026-11-15-pi-context.md) and the
[model-change record](2026-11-14-model-change-in-conversation.md) used the owner's
profile and Host RPC, not an isolated fake-auth dashboard browser setup. They are not
safe setup instructions for this task. The older
[harness-switcher record](2026-10-22-harness-switcher.md) documents the agent-browser
runner consuming an already-authenticated tab, not creating a disposable profile.

The [Pi change browser matrix](2026-10-30-pi-change-browser-matrix.md) does document
isolation: separate `DSH_HOME`, workspace, Pi config and sessions under a temporary
root, with deterministic offline provider behavior from `pi-change-fixture.js`.
Its local `fixtures/pi-change-web.mjs` replaces the copied adapter's Host entry with a
Pi-only change-test composition. It does not install the dashboard service or configure
a fake central auth store, so it cannot supply this acceptance as-is. No new harness
was built and no existing fixture was changed.

The existing dashboard browser scenario intercepts `window.fetch` with fake route
responses. It requires an already-running authenticated Host tab and does not create a
profile or auth store. Its apply response models `applied-hold-remains`, not a cleared
hold. Running that scenario alone would not establish the entire requested acceptance.
It was not run.

Consequently, this handoff does not establish that an installed Host renders the sidebar
entry, selects the keyed panel when clicked, renders Overview from a fake route,
shows Pending after provider addition, clears the hold on apply, or supports panel tab
navigation. It also does not establish a browser fake-provider login round trip.

## Version and transport inspection

Read-only inspection of the global npm installation found `@deepseek-ai/dsh` version
`0.2.2-rc.3`, the slice's development pin. Its `dsh-client-connection/src/rpc.ts`
declares `ConnectionFetchMethod = 'GET' | 'HEAD' | 'POST'`.
`src/rpc-host.ts` looks up the exact pathname, restricts matching routes to owner peers,
and returns a plain-text `not found` 404 without a `no-store` header for an unmatched
endpoint. This confirms the documented fixed-path HTTP constraint and transport-owned
404 exception; it is source inspection, not a running-Host HTTP probe.

## Unverified work and handoff

The live SIWC login round trip and a real provider add remain for the owner on the live
installation. Real account switching, native runtime activation through the dashboard,
installed sidebar/icon rendering and all browser steps above were not verified here.
No real OpenAI account, owner profile or real `~/.pshermes` configuration was used for
browser acceptance; no Host was launched or owner configuration modified by this task.

The only shipped edits are the new top section of `docs/STATUS.md` and this record.
No features, fixes, refactors, source/test edits or new tests were added. Independent
review and the missing isolated browser acceptance remain separate gates; the passing
suites do not close those gaps.
