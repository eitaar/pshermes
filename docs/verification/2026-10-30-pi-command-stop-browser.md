# Pi extension-command Stop: browser boundary

## Result

**Direct Stop-button acceptance now passes in the isolated browser fixture**
with the client correction described below. The initial check reproduced
the missing Stop control; its evidence is preserved here.

PR #13's runtime fix was first installed as `main-ce79deb`. PR #14's client
correction is now merged as `f7b0fc1` and installed as `main-f7b0fc1`; see the
live rollout below. The command-execution browser tests used a separate
temporary profile, not existing owner conversations.

Before the client correction, the real dsh composer retained the claimed
extension-command text while submitting and locked editing. Its primary button
remained disabled **Send message**, not **Stop generating**, with no separate
Stop control. Runtime cancellation alone did not establish usable WebUI Stop.

## Setup and evidence

- Installed dsh `0.2.1-rc.3`, pinned real Pi `1.4.0`, Chromium via a dedicated
  agent-browser session `pshermes-stop-check`.
- Isolated `DSH_HOME`, workspace, Pi config and native-session directories under
  `%TEMP%/pshermes-stop-web-p89QPK`; no real provider credentials/config copied.
- The isolated adapter package copied the frozen release's client and runtime.
  Only its Host entry was replaced with fixture composition, mounting the
  production `mountAgent`, command registry, `createPiRuntime`, mapping store and
  conversation routes for Pi, without starting a Hermes backend. This is not a
  full production Host-composition acceptance claim.
- Explicit fixture extensions supplied the offline scripted provider and a
  `pshermes-fixture-wait` command whose handler notifies entry and never resolves.
  No production extension/tool implementation was replaced.
- Created the fresh Pi conversation through the real harness menu, selected
  `/pshermes-fixture-wait` from actual command suggestions and submitted it.
  Asserted the exact conversation ID before each consequential operation:
  `session-pshermes-pi-69eb0275-6594-4904-8080-8647ea6b09b0`.
- The Agent reported `running`, mapping `pending:true`, and native model state
  remained idle. The page displayed **Running…** and a noneditable composer
  containing the command, but no Stop button.

Screenshots and structured results are local artifacts in the scratch root:
`no-stop-button.png`, `after-reload-unknown.png`, `after-discard.png` and
`browser-result.json`. Private Host logs and tokenized URLs are not reproduced.
The scratch setup initially disabled the adapter Host entry, which also omitted
its client contribution; the final copied-package fixture retained that client.
The isolated Host also reported an unrelated pending `ui-deliverables` service
(`workspaceChanges`); no deliverables acceptance is claimed.

## Observed recovery (not a Stop-button pass)

Reloading the browser cancelled the in-flight command request. After reload:

1. The Agent became `idle`, while `pending:true` and `recoveryRequired:true`
   remained. The UI showed **Pi · 結果未確定** and the explicit discard button.
2. Clicking discard on this scratch conversation cleared pending, retained the
   same native ID and did not replay the command.
3. A subsequent native `/pshermes-fixture-stats` command succeeded through the
   composer; its fixture reported `networkRequests:0`.
4. The scratch native transcripts contained zero user-message entries: no model
   prompt or inference was performed.

Thus browser-request cancellation, unknown-outcome presentation and explicit
scratch discard/follow-up worked even before the UI correction. Browser reload
is not recommended as a general safe cancellation mechanism for arbitrary tools
or delegated/background work.

## Source boundary

Installed `dsh-client-ui-conversation/lib/client.js`:

- `19131–19136`: the primary control stops only while running with an empty or
  blocked draft; a nonempty submitting command keeps Send selected.
- `19272–19315`: the extra Stop control is only for a continuable subagent;
  the primary control follows the draft-dependent selection above.
- `19555–19610`: double-Escape cancellation requires an open model turn, so it
  is not evidence of an available command-only cancellation control.

## Client correction and direct-click verification

The adapter now contributes a **コマンドを停止** button to its existing public
`conversation.input.left` settings seat only when an owned Pi/Hermes session
is running and `useInput` reports a submitting command claim. It uses that exact
session scope's existing `conversation.cancel()` service. No new HTTP route,
DOM mutation, native component replacement, draft clearing, discard, prompt
submission or dsh source modification is involved. Cancellation failures are
shown as an alert; ordinary model-turn and native-session controls are unchanged.

Both the client unit regression and the real-browser regression failed before
the correction with `a locked nonempty command draft must offer Stop` (the unit
message additionally says `still`). The final browser run passed **1/1** with
zero skips, clicking the actual button without reload:

1. A fresh isolated Pi conversation submitted the never-resolving fixture
   command through the real suggestions/composer.
2. The Stop control was visible and clickable despite the noneditable draft.
3. Clicking it ended the command, returned the editor to editable, removed the
   command Stop control and displayed **Pi · 結果未確定**.
4. Explicit UI discard removed the recovery banner without replay. The next
   read-only fixture stats command succeeded and reported `networkRequests:0`.

Current screenshots in the scratch root: `command-stop-visible.png`,
`command-stop-unknown.png` and `command-stop-followup.png`.

Reusable opt-in: `test/pi-command-stop-browser.test.js`, with
`PSHERMES_PI_STOP_BROWSER=1`, `PSHERMES_AGENT_BROWSER_ENTRY` and
`PSHERMES_BROWSER_SESSION` pointing at the authenticated isolated fixture tab.
`PSHERMES_STOP_ARTIFACTS` optionally selects an existing screenshot directory.
Do not enable it on an owner profile: it creates a fresh fixture conversation,
executes fixture commands and explicitly discards that scratch unknown outcome.

The installed-dsh/Pi adapter/session/deletion-plugin suite reports **301 tests,
291 passed, 0 failed, 10 opt-in browser skips, 0 TODO**; the new browser case
passes separately as noted above. All three changed JavaScript files pass
syntax checks and `git diff --check` passes. Active LSP checks on those three
files are inconclusive with no reported errors, not confirmed clean.

The previously stopped live Host was separately restored using the existing
installed release, without configuration or history edits: bootstrap 303,
authenticated page/wordmark/models 200 and no activation failures. This launch
recovery was not deployment of the new client code.

## Live rollout after PR #14

Deployed merged `f7b0fc1` as a clean `git archive` frozen release at
`C:/Users/eitab/.dsh/local-packages/main-f7b0fc1`. Its own fresh related-suite
run passed **291/301, zero failures, ten browser skips**. The separately passing
isolated direct-click browser result above was not rerun on owner conversations.

- Verified the old Host's PID/command line and zero running sessions across all
  511 list entries immediately before switching.
- Saved profile/lockfile and four mapping/evidence/workspace storage backups in
  the release's `backup-profile` and `backup-storages`; SHA-256 manifests and
  rollout stages are in `deployment.json`. Previous release `main-ce79deb` is
  retained for recovery; storage rollback is not an automatic operation.
- Repointed all four `@pshermes/*` file dependencies and reinstalled offline with
  scripts disabled. Bundles, `cordis.yml`, `cordis.patch.yml` and
  `pnpm-workspace.yaml` stayed unchanged. All 45 packaged files matched the
  frozen release, including the new client control.
- Stopped the old owned Host once, confirmed exit and launched one replacement
  from the existing repository workspace. The verified replacement PID is 3596
  on `http://127.0.0.1:63679`; its private log and owner record are in the release,
  and `%TEMP%/pshermes-ui-current.json` points at that owner record.
- Fresh login returned 303, authenticated HTML/wordmark/models/catalog returned
  200, and unauthenticated catalog returned 401. Exactly the configured dsh/Pi
  models were listed; no activation/import failures were reported.
- An authenticated browser loaded the actual page with session rows and editor.
  Its plugin bundle served `data-pshermes-command-stop` and the scoped Stop
  callback. The current private login URL was also opened in the system browser;
  the automation browser was closed after inspection, not the Host.

No existing owner conversation received a command, Stop, discard or resend for
this rollout. The browser may create its ordinary empty draft on opening; this
is not inference or command execution. Direct-click behavior is proven by the
isolated fixture, while the live check proves installation, startup and client
code delivery, not full production-workflow acceptance.
