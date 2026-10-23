# Restore the native Effort selector — 2026-10-23

## Symptom and causes

The owner reported that Effort had disappeared and requested it for both
**dsh/River and Hermes**. Hermes-to-Pi/dsh delegation is deferred.

The real stock ModelSelect showed only its Model row. Two separate causes were
confirmed before editing:

1. The local `pshermes-poc` River models were hand-declared with only ID/name.
   dsh's pi-ai adapter gives such entries no inferred reasoning capability.
   The Host catalog therefore omitted `reasoning`, and the stock UI correctly
   omitted its Effort row. Official DeepSeek entries did have their metadata;
   their effort levels cannot simply be copied to a different provider.
2. The pshermes ModelDirectory adapter explicitly removed Hermes reasoning
   metadata and its route rejected effort. That earlier unsupported-control
   limitation is replaced here for explicitly configured model-routed views.

## Minimal behavior changes

- Keep the actual stock ModelSelect and `/model` contribution, including native
  radio items, keyboard navigation and error presentation. No second selector.
- Changing model/provider still creates a separate conversation. **Changing only
  effort keeps the current ID, owner and history.** dsh forwards to the original
  native `selectModel`; it still saves the native default, as the stock picker
  does. Native global catalog and manual session directories are unchanged.
- `modelRoutes` accepts an optional Hermes `reasoningEfforts` list for the exact
  provider/model. Nonempty, unique native wire words are required; wrong types,
  display commands (`show`/`hide`), unrecognized words and dsh capability overrides
  in this table are rejected. dsh capabilities belong in its provider profile.
- The owner-only POST `/api/pshermes/hermes/reasoning` accepts only
  `{ sessionId, reasoningEffort? }` and validates the indexed view, mapped Hermes
  provider and configured allowed effort before calling the mounted handle.
  Client-selected global scope, model, provider or native ID is not accepted.
  The response is `no-store`; backend failures return generic 503 errors.
- A fresh, untouched Hermes draft saves the effort without creating a native
  session. Its first real creation sends top-level native `reasoning_effort`.
  Existing mapped sessions pass the same identity/history reconciliation gate
  before `config.set` with **session_id and scope: session**, then `config.get`
  must report the selected value. Running/disposed sessions refuse changes.
- The saved view's optional `modelRoute.reasoningEffort` is additive to the
  existing v1 schema. After lazy native resume, the override is reapplied only
  after identity/idle/history verification and its value is checked before
  prompt dispatch. No automatic prompt replay or global config.yaml write.
- Selecting the native **Default** entry reads Hermes's configured reasoning
  default, validates it, and saves/applies that concrete value to this session.
  It is not a request to change the global default. Lazy info without effort
  uses the session-scoped getter so the UI does not discard the actual setting.
- Permission/approval display remains read-only. Manual Hermes mode retains its
  previous bounded read-only controls; the new Hermes Effort path is for
  configured **pshermes model-routed** conversations.

## Local configuration verified

River's [official inference controls](https://docs.river.ai/guides/inference-controls/)
document DeepSeek-V4.1-Flash `none`/`high`/`max` (not the official DeepSeek route's
whole ladder). The owned `pshermes-poc` profile was corrected for both its
`deepseek-ai/DeepSeek-V4.1-Flash` and `deepseek-ai/DeepSeek-V4.1-Flash-1017` entries:

```yaml
reasoningEfforts: { off: none, high: high, max: max }
compat:
  supportsReasoningEffort: true
```

The native adapter now advertises Off/High/Max to ModelSelect. The `off: none`
wire mapping is important: simply omitting reasoning could leave a provider's
thinking default enabled. An assert-based dry run of the installed pi-ai
OpenAI Completions protocol captured its payload before dispatch and verified
**Off → `none`, High → `high`, Max → `max`**, with zero network requests.

The installed Hermes Nous reasoning-capability cache for the exact solar model
advertised reasoning, disable allowed, and these seven efforts. The owned
verification overlay now declares them explicitly:

```yaml
modelRoutes:
  upstage/solar-mini4:free:
    harness: hermes
    provider: nous
    reasoningEfforts: [none, minimal, low, medium, high, xhigh, max]
```

These are local provider/model facts, not universal defaults. Do not use this
list for a different model without verifying its serving route's capabilities.
The previous unrelated River models were not changed. No credentials were
copied into the repository or these notes.

## Verification

- Browser regression was red on **“Hermes must retain the stock Effort row”**
  before deployment, then green for both owners. It drills into the real native
  Effort pane and verifies visible High/Max rows without mutating settings.
- An explicit smoke test used only the existing dedicated marker conversations:
  dsh `45f5a19c…` changed Default → Max, Hermes `446f842a…` changed Medium → High.
  Both kept their IDs and displayed the choice after reload. The Hermes owner
  GET reported `reasoningEffort: high`. Both were restored to their prior values.
- The local view index retained the restored Hermes override `medium` under
  the same session ID and v1 table. Unit coverage verifies resume reapplication,
  busy rejection, Default handling and no global writes or extra prompts.
- A separate authenticated native Gateway check created one empty solar session
  with `reasoning_effort: high`; session-scoped `config.get` returned `high`.
  It submitted **no prompt** and did not acquire backend shutdown ownership.
- Screenshots inspected: `%TEMP%/pshermes-effort-dsh.png` and
  `%TEMP%/pshermes-effort-hermes.png`. Menus and their selected rows are visible,
  not merely present in the DOM.
- Full installed-SDK and real-browser suite: **117/117 passed, zero skips**.
  Validation, provider/model/effort mismatch refusal, native directory lifecycle
  and the earlier fast-switch behavior remain covered. Syntax/diff checks pass
  aside from LF/CRLF warnings. Seven active LSP source probes reported zero
  diagnostics but all timed out, so **no clean-LSP claim** is made.

The verification Host was ownership-checked and idle before replacement for
server-route/schema/profile changes. Sources were explicitly copied to the
installed adapter because worktree hardlinks are not reliable. URL tokens and
native credentials are not recorded. Existing histories were not replayed or
rewritten; the smoke test changes only settings on known verification views.

## Limits

No paid inference or output-quality comparison was run for the new effort
settings. Native setting readback and the local River payload check establish
correct control wiring, not that every serving model scales reasoning tokens as
its label implies. Future provider capability changes require updating the
native provider metadata or the explicit Hermes list. Direct mutation RPCs and
manual Hermes controls are not expanded by this patch. Unknown permissions
remain unknown; reasoning effort is not an approval or security policy.
