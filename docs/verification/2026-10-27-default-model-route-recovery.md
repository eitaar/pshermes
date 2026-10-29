# Preview default-model routing recovery

## Report and cause

Both choosing **pshermes** in the mode menu and clicking **New session** failed
with `Choose a configured model and an available workspace`.

Authenticated inspection of the running `pshermes-poc` preview established:

- The native default was provider `river`, model
  `deepseek-ai/DeepSeek-V4.1-Flash-1017`.
- The temporary launch overlay supplied only the GLM-to-Pi route used for earlier
  file-change verification. The default model had no route.
- Posting that default model **without any workspace field** reproduced HTTP 400
  with the exact reported message. Workspace membership was not the cause.

Both UI actions share `startPshermes`, which submits the native default. Refusing
an unmapped model is intentional (ADR-0030); adding an inferred runtime fallback
would violate that contract. The preview configuration was incomplete.

## Repair

Restored the previously verified explicit entry in the running temporary overlay:

```yaml
modelRoutes:
  deepseek-ai/DeepSeek-V4.1-Flash-1017:
    harness: dsh
    provider: river
```

The existing `zai-org/GLM-5.3-Flash` → Pi / `custom-river-ai` entry remains intact.
The temporary `pshermes-change-browser-check.mjs` launch driver was corrected too,
so its next launch does not recreate this missing-default configuration.

Only the verified preview Host was restarted after checking **zero running turns**.
No adapter product source or persistent profile settings were changed for this
repair, and the selectively deployed Pi recovery runtime was not overwritten.
The running origin remains `http://127.0.0.1:50808`.

## Fresh verification

Added the opt-in test **pshermes and New session create distinct conversations
with the configured default model** in
`packages/pshermes-hermes-adapter/test/client-browser.test.js`.

- Before the overlay correction: it failed with HTTP **400** and the exact
  reported message.
- After correction: it passed, including a repeated final run. Both real UI
  actions return **201**, open distinct session IDs, use the same model/workspace,
  and issue exactly one creation request per click. No prompt/command submission
  was observed by its fetch instrumentation.
- Model-routing and client unit suites: **34 passed, zero failures/skips**.
- Active LSP probe of the changed browser test: **zero diagnostics**.
- Authenticated origin: **200**; the advertised routing table contains both the
  restored native-default route and the existing Pi route.
- The Pi mapping database remains equal to its pre-restart snapshot after the
  browser tests. The previously recovered `こんにちは！` view reaches `ready` with
  `recoveryRequired: false` after lazy Pi startup. No inference was sent.

## Boundaries

This is a configuration repair in the local preview, not an inference or
whole-worktree release check. Empty verification conversations were created;
existing histories were not deleted. Other unmapped models still require explicit
configuration. Session-deletion work remains paused. Helium itself was not driven
for this final check; the regression used a separate authenticated browser tab.
