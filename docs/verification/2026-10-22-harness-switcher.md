# Harness switcher in the sidebar brand row (2026-10-22)

**78 tests pass**, including the opt-in real-browser visibility check. The top-left
brand row shows the pshermes mark and a dropdown whose SVG wordmark reports the
owner of the open conversation:

- **Hermes** — the supplied serif wordmark, for a Hermes-owned conversation
- **DeepSeek Harness** — the original dsh `BrandWordmark`, for an ordinary dsh
  conversation or a blank New Session

The menu offers **Hermes** and **DeepSeek Harness**. Both items *start a new
conversation*; neither rebinds the conversation on screen.

## Implementation

- `src/client.js` fills the two public single-occupant seats
  `sidebar.brand.mark` and `sidebar.brand.name` through `ctx.slots.inject()`.
  The label reads `session.projectionValues.agentPreset` of the session with a
  main-view retain count, compared against `pshermes-hermes-owned`.
- The mark is the supplied logo, copied to `assets/brand.svg` and served by
  `GET /api/pshermes/hermes/brand.svg` from the same owner-only carrier. The SVG
  is black, so one injected rule inverts it under `[data-ds-dark-theme]`.
- Menu actions: Hermes posts to the existing create route and opens the new view
  through `uiWorkspace.openSession`; DeepSeek Harness calls the native
  `uiWorkspace.startSession`. No custom composer, Chat view or navigation.
- `dsh-layer.yml` disables `ui-brand-official`, because `sidebar.brand.*` are
  **single** seats: the official occupant conflicts with any second registration
  and our entry then fails to activate. This is the only default row pshermes
  disables beyond the legacy prompt router.
- The former create-only footer button is gone. The expanded sidebar uses the
  brand row; the collapsed rail renders the same switcher in `sidebar.footer.action`.
- Both layouts use the shell's `Menu` primitive with `portal: true`. Its body
  portal escapes the brand row/sidebar clipping and supplies positioning,
  keyboard navigation, focus restoration and outside-pointer dismissal. Trigger
  clicks stop propagation to the shell's surrounding New session button.

## Actual checks (pinned dsh `0.2.1-rc.2`, Hermes `0.22.2`)

| Check | Result |
| --- | --- |
| Brand slot conflict | **Found and fixed.** With `ui-brand-official` active, `@pshermes/hermes-adapter` booted as "1 entry did not activate / failed"; after disabling that row the mark rendered at 24px and the dropdown appeared. |
| Logo asset | **Pass.** `GET /api/pshermes/hermes/brand.svg` returned `image/svg+xml`; the `<img>` rendered 24×24 in the expanded row. |
| Label follows the owner | **Pass.** An existing Hermes conversation showed `hermes▾`; a dsh conversation showed `deepseek harness▾`; a fresh blank showed `deepseek harness▾`. |
| Menu → Hermes | **Pass.** Created `session-pshermes-hermes-05601f53…`, opened it, label switched to `hermes▾`, menu closed. |
| Menu → DeepSeek Harness | **Pass.** Native blank session created and selected, label switched to `deepseek harness▾`, standard composer available. |
| Menus close | **Pass.** Selecting an item, Escape and an outside pointer close the portalled menu. |
| Collapsed sidebar | **Fixed.** The brand row unmounts in the 56px rail, so the switcher disappeared. A `sidebar.footer.action` registration now renders a 36px `D▾`/`H▾` trigger only when that seat reports `wide: false`; its menu opens to the right. Clicking Hermes from the rail created a conversation and the letter flipped to `H▾`. |

An intermediate run failed for an unrelated self-inflicted reason worth
recording: launching the verification Host from the temp directory made
`PSHERMES_POC_CWD` the temp directory, so the session publisher refused to attach
the persisted session whose cwd is the repository. It fails closed rather than
attaching a mismatched session. The same run also left a stale session write
lease while a second Host was still alive; a hard-killed Host does not release it
until its process actually exits.

## Correction: menu existed but was invisible (23:35)

The previous DOM-only checks were insufficient: clicking the expanded trigger
set `aria-expanded=true` and mounted two menu items, but the shell's brand button
and logo row have `overflow: hidden`. The screenshot showed no menu, and
`document.elementFromPoint()` at each item's center hit the sidebar instead.
Increasing z-index cannot escape clipping. This reproduces the user's report
that clicking did nothing; it was not an authentication problem.

`test/client-browser.test.js` now clicks the actual trigger and checks both items'
center-point hit targets in expanded and collapsed layouts, plus Escape and
outside-pointer dismissal. It failed before the fix with
`expanded: DOM presence alone is not visibility` and passes with the shell Menu
portal. The layout transition is awaited through a hit-test predicate, not a sleep.

The deployed profile's client file had a different inode from the worktree, so
editing the repository alone did not update the running UI. Copying the updated
client to the profile and reloading was sufficient; the Host was not restarted
and its URL did not change. A screenshot was inspected at
`%TEMP%/pshermes-menu-visible.png`. Real pointer selection then created Hermes
view `session-pshermes-hermes-646ab8a8…` with label `hermes▾`, followed by native
view `session-243c3c39…` with label `deepseek harness▾`, with no alerts.
No provider prompt was sent for this UI-only recheck.

The full suite with the installed SDK and browser flags passed 77/77, no skips.
Without browser flags, that one test deliberately skips (76 pass). Syntax and
`git diff --check` pass; the latter only reports LF/CRLF conversion warnings.
Active LSP checks reported no findings, but two files were inconclusive under
push-only diagnostics, not confirmed clean.

## SVG wordmarks

The visible owner text was replaced at the user's request. dsh reuses the shell's
original `BrandWordmark` at size 24 with `includeMark: false`; no copied dsh
artwork or new dependency is needed. Its SVG inherits `currentColor`.

`assets/wordmark.svg` derives from the user-supplied `hermes_logo.svg`; the source
file remains untouched. Its viewBox is cropped from `0 0 300 150` to
`0 40 300 70`, removing excess vertical whitespace. The R counter's white path
is joined to the R outline under `fill-rule="evenodd"`, making the counter truly
transparent. The black SVG displays at 86×20 and uses the existing dark-theme
inversion rule. It is served read-only by the owner route
`GET/HEAD /api/pshermes/hermes/wordmark.svg`, beside the unchanged brand asset.
Accessible trigger labels and collapsed H/D labels remain unchanged.

Both wordmarks were inspected in light and dark themes, with screenshots at
`%TEMP%/pshermes-wordmark-{dsh,dsh-light,hermes-dark,hermes-light}.png`.
Selecting existing native and Hermes rows switches the SVG without creating a
conversation or sending a prompt. The full suite passes 78/78, including the
installed SDK and expanded/collapsed menu hit-tests. A controlled Host restart
was needed for the new asset route; the new private login URL was opened in the
default browser from `url.txt` (no token recorded here). Syntax and whitespace
checks passed. The four changed-JS active LSP probes were inconclusive (three
timeouts and one silent-on-clean server); no clean-LSP claim is made.

## Limits

The switch is a *start-new* menu, not per-session harness rebinding, and there is no
Pi option. Labels read the Host projection, so a session whose projection is
absent (for example before its first projection read) shows `deepseek harness`.
The shell renders the brand identity inside an `aria-hidden` container, so the
expanded-state trigger is invisible to assistive technology; the rail trigger is
not. The menu now uses the shell's portalled primitive and its keyboard behavior;
this does not repair the shell's hidden expanded trigger. Only the owner principal can reach the brand route. Model and
permission controls still do not prove Hermes' effective settings, and
unload/HMR with live work, planning/approval surfaces and Hermes-to-Pi/dsh
delegation remain open.

## Reproduce

```bash
PSHERMES_DSH_ENTRY='C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js' \
  node --test packages/*/test/*.test.js
```

For the opt-in browser test, first open an authenticated verification tab in a
named agent-browser session (no tokens in the command or test source), then run:

```bash
PSHERMES_DSH_ENTRY='C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js' \
PSHERMES_AGENT_BROWSER_ENTRY='C:/Users/eitab/AppData/Roaming/npm/node_modules/agent-browser/bin/agent-browser.js' \
PSHERMES_BROWSER_SESSION=pshermes-authcheck2 \
  node --test packages/*/test/*.test.js
```

The browser test opens/closes the menu, toggles the sidebar and leaves it expanded;
it does not create conversations or submit prompts. Verify installed client bytes
match the worktree: precise edits may break an earlier hardlink. Reinstall the
profile package when adding files
(`dsh plugin --profile pshermes-poc remove/add @pshermes/hermes-adapter`).
