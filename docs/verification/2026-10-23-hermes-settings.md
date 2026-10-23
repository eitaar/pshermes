# Read-only Hermes settings and owner label (2026-10-23)

## Decision and boundary

The user chose a bounded adaptation inside pshermes instead of changing dsh.
Hermes conversations show the native model/approval report read-only; misleading
native dsh composer controls are hidden only within that conversation. Ordinary
dsh conversations retain their original controls.

`pshermes-hermes-owned` remains the durable reserved preset ID. It prevents cold
native activation from running a Hermes transcript when the owner is absent.
Only the displayed header label becomes **Hermes**; no stored preset is renamed
or registered as a runnable dsh preset.

## Implementation

- `runtime.readSettings()` uses the existing mapping and lazy resume/history gate
  to inspect a mapped conversation without a prompt or automatic continuation.
  An untouched view returns `not-started` without creating a native session.
- Only the model, provider, reasoning effort, approval mode, effective `yolo`
  boolean and observation time cross the settings route. No full config,
  credentials, tool bodies or system prompts are exposed or persisted.
- Same-session `session.info` events update the snapshot. Missing or untyped
  permission fields remain unknown. A disconnected/disposed backend is not
  reported as having current verified settings.
- `GET /api/pshermes/hermes/settings?sessionId=…` is an owner-only exact carrier
  route. It rejects missing/duplicate/extra selectors with 400, native/unknown
  views with 404, read failure with 503, and always uses `cache-control: no-store`.
- A session-scoped `conversation.input.left` contribution fetches the snapshot
  every five seconds, cancels on unmount and does not show another session's
  snapshot during navigation. Fetch errors replace old settings with unknown.
- Per-conversation CSS hides the native model, permission, planning and hero
  preset selectors. A header contribution displays Hermes and hides the pinned
  native preset label. These are presentation changes, not access-policy gates.
- The gateway now supports independently disposable subscribers. Real testing
  found its former single listener let the turn subscription replace the
  settings subscription, so only the initial lazy model was displayed. A raw
  WebSocket regression test failed before the Set-based listener fix and passes
  after it. Turn streaming and settings now receive the same native events.

## Native checks

Pinned dsh `0.2.1-rc.2` and Hermes `0.22.2`, profile `pshermes-poc`.
No config/permission/model setter or global Hermes stop was used.

| Check | Evidence |
| --- | --- |
| Header label | Existing Hermes conversations display **Hermes**, not the reserved ID. Ordinary dsh still shows its preset label. |
| Untouched view | New Hermes view `session-pshermes-hermes-e9de1ffc…` showed **初回送信後に取得** and approval **未確認**. Its native preset chip was hidden. |
| Lazy reconnect | Existing mapped view resumed without sending; native model returned, while omitted approval fields displayed **未確認**, not an invented Workspace Write or safe/manual claim. |
| Fresh provider turn | The dedicated view returned **SETTINGS-OK**, then after controlled Host replacement returned **SETTINGS-INFO-OK**. Both were real replies, not history seeded by the adapter. |
| Native metadata | After the subscriber fix, `session.info` reported model `upstage/solar-mini4:free`, provider `nous`, effort `medium`, approval mode `smart`, effective `yolo: false`. The UI showed the native model and **承認: smart**. No model/approval setting was changed. |
| Fetch failure | A temporary verification-browser stub made only the settings GET return 503. UI changed to **取得不可 / 未確認**, with native dsh controls still hidden. Removing the stub restored the native values on the next poll. No backend credential or provider behavior was stubbed. |
| Native dsh preserved | Switching to an ordinary dsh row removed Hermes settings and restored visible original model and permission selectors. |
| Menu preserved | Actual center-point hit-tests pass for both items in expanded and collapsed layouts. |

Screenshots were inspected at `%TEMP%/pshermes-settings-hermes.png` and
`%TEMP%/pshermes-settings-native-confirmed.png`. The read-only route and runtime
changes required controlled replacement of the verified verification Host;
conversation mappings were retained. The current private login URL remains in
`%TEMP%/pshermes-create-CdnCEB/url.txt`; it is not recorded here.

## Limits

- This is a **pinned dsh DOM** workaround, explicitly selected by the user.
  The native `data-slot` wrappers and preset label class must be rechecked on
  upgrades. The code marks those shortcuts; it does not modify dsh itself.
- CSS does **not** disable remote APIs or every slash-command path. Those remain
  dsh operations, not Hermes model/permission setters. This is not a security
  boundary, native-control synchronization or central approval enforcement.
- Settings are the latest native observation, not an atomic live policy proof.
  Lazy resume omits approval fields; the UI reports unknown until a full native
  event. A new view does not allocate a backend conversation merely to display
  its defaults. Unknown/failed reads never claim safe permissions.
- No model picker, approval mutation, cross-runtime permission equivalence,
  attachment support, full unload/crash matrix or delegation is added here.

## Reproduce

Start an authenticated verification tab with an expanded workspace containing
both a Hermes and an ordinary dsh conversation. Tokens stay in the private login
file, not test source or recorded commands.

```bash
PSHERMES_DSH_ENTRY='C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js' \
PSHERMES_AGENT_BROWSER_ENTRY='C:/Users/eitab/AppData/Roaming/npm/node_modules/agent-browser/bin/agent-browser.js' \
PSHERMES_BROWSER_SESSION=pshermes-authcheck2 \
  node --test packages/*/test/*.test.js
```

The browser tests navigate existing rows and toggle menus; they send no prompts.
Without browser flags, the two real-browser tests deliberately skip. Unit tests
cover allowlisting, identity-scoped native notifications, disconnect behavior,
no native allocation for untouched views, route refusal/error paths and unknown
permission display.

Final recheck: **87/87 tests passed, zero skips**, including the installed SDK and
both real-browser tests. Syntax checks and `git diff --check` passed (only
LF/CRLF conversion warnings). Six active LSP source probes timed out; no clean
LSP claim is made. The old cached unchecked-URL finding was stale: settings URL
parsing is now inside try/catch and returns 400 on invalid input.

After the verification environment stopped overnight, it was relaunched from
the repository root with the same owner record and session mappings. The test
now selects the last visible ordinary dsh row rather than a transient selected
blank (which disappears after navigation), checks the authenticated-tab
precondition, and bounds each browser subprocess to 30 seconds. No provider
prompts were replayed during that final recheck.
