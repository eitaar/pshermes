# Harness switcher in the sidebar brand row (2026-10-22)

**75 tests pass.** The top-left brand row now shows the pshermes mark and a
dropdown whose label is the owner of the open conversation:

- **hermes** — a Hermes-owned conversation
- **deepseek harness** — an ordinary dsh conversation or a blank New Session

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
- The duplicate footer button from the previous commit is gone; the brand row is
  the single entry point.

## Actual checks (pinned dsh `0.2.1-rc.2`, Hermes `0.22.2`)

| Check | Result |
| --- | --- |
| Brand slot conflict | **Found and fixed.** With `ui-brand-official` active, `@pshermes/hermes-adapter` booted as "1 entry did not activate / failed"; after disabling that row the mark rendered at 24px and the dropdown appeared. |
| Logo asset | **Pass.** `GET /api/pshermes/hermes/brand.svg` returned `image/svg+xml`; the `<img>` rendered 24×24 in the expanded row. |
| Label follows the owner | **Pass.** An existing Hermes conversation showed `hermes▾`; a dsh conversation showed `deepseek harness▾`; a fresh blank showed `deepseek harness▾`. |
| Menu → Hermes | **Pass.** Created `session-pshermes-hermes-05601f53…`, opened it, label switched to `hermes▾`, menu closed. |
| Menu → DeepSeek Harness | **Pass.** Native blank session created and selected, label switched to `deepseek harness▾`, standard composer available. |
| Menus close | **Pass.** Selecting an item and pressing Escape both close the menu. |
| Collapsed sidebar | **Fixed.** The brand row unmounts in the 56px rail, so the switcher disappeared. A `sidebar.footer.action` registration now renders a 36px `D▾`/`H▾` trigger only when that seat reports `wide: false`; its menu opens to the right. Clicking Hermes from the rail created a conversation and the letter flipped to `H▾`. |

An intermediate run failed for an unrelated self-inflicted reason worth
recording: launching the verification Host from the temp directory made
`PSHERMES_POC_CWD` the temp directory, so the session publisher refused to attach
the persisted session whose cwd is the repository. It fails closed rather than
attaching a mismatched session. The same run also left a stale session write
lease while a second Host was still alive; a hard-killed Host does not release it
until its process actually exits.

## Limits

The switch is a *start-new* menu, not per-session harness rebinding, and there is no
Pi option. Labels read the Host projection, so a session whose projection is
absent (for example before its first projection read) shows `deepseek harness`.
The shell renders the brand identity inside an `aria-hidden` container, so the
expanded-state trigger is invisible to assistive technology; the rail trigger is
not. The menu is a plain positioned list, not the shell's portalled menu
primitive: it does not trap focus, so keyboard users tab out of it instead of
cycling inside. Only the owner principal can reach the brand route. Model and
permission controls still do not prove Hermes' effective settings, and
unload/HMR with live work, planning/approval surfaces and Hermes-to-Pi/dsh
delegation remain open.

## Reproduce

```bash
PSHERMES_DSH_ENTRY='C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js' \
  node --test packages/*/test/*.test.js
```

Reinstall the profile package after adding files
(`dsh plugin --profile pshermes-poc remove/add @pshermes/hermes-adapter`), then
use the top-left dropdown.
