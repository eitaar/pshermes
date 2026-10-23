# Model-driven pshermes mode — 2026-10-23

## Corrected concept and selector

pshermes is **model-driven**, not another harness. The dropdown has three entries:
**pshermes**, **Hermes**, and **DeepSeek Harness**. The latter two are explicit
manual runtime choices. The menu entry `pshermes` is plain text, while the
separate top-left wordmark remains SVG artwork. **New Session** and Ctrl+Alt+N
now default to pshermes in the active workspace; existing views are untouched.
Explicit native preset/draft requests still use the native path. Failed default
creation uses the native notification and never silently falls back to dsh.

The owner specifically requested **dsh's default model selector**, not a custom
second-stage menu. The earlier bespoke model submenu is removed. Choosing
pshermes starts with the native default model, provided that model has an
explicit mapping. The user then uses the existing composer **ModelSelect** and
its native model list, search, keyboard handling and `/model` UI. Selecting a
model starts a separate conversation on its mapped runtime; existing history is
not moved, replayed or rebound. See ADR-0030 and ADR-0136.

## Implementation

- `src/model-routing.js` exposes owner-only exact GET `/api/pshermes/models`
  and POST `/api/pshermes/sessions`. `config.modelRoutes` maps exact model IDs
  to `{ harness: 'dsh' | 'hermes', provider }`, with optional per-model
  `reasoningEfforts` for Hermes. Invalid tables fail activation;
  unknown models are refused rather than assigned a guessed runtime.
- Requests accept `{ model, workspaceId?, reasoningEffort? }`, never a client-
  chosen harness, native session ID or directory. Malformed selectors are
  rejected before creation. Responses are `no-store`; backend errors are generic.
- dsh sessions use a fresh server-minted `session-pshermes-model-UUID`, native
  session creation and native model selection, including optional native
  reasoning effort. Returned identities must match. Saving uses the actual live
  Session object in `ctx.sessions.flush(session)`.
- Hermes retains the reserved `pshermes-hermes-owned` identity. The per-session
  model/provider route is stored additively in the existing v1 view table and
  applied through native `session.create`, not by editing global configuration.
  Native create/resume model mismatches block prompt dispatch. Configured
  Hermes reasoning levels now populate the stock Effort menu, with native
  setting/readback and persistence described in [effort verification](2026-10-23-effort-selector.md).
  Effort-only changes keep the same conversation: dsh uses native selectModel;
  Hermes uses a validated owner route and session-scoped config.set/config.get.
  Selecting a different model still creates a new conversation.
- The **real stock selector** is not copied, replaced or re-registered. The client
  adapts the existing `modelDirectories.directoryFor` only for pshermes session
  IDs. It retains each native ModelDirectory, adds configured models to its
  session-local catalog, and directs selections to the model-routing endpoint.
  Manual session directories and the global native catalog remain unchanged.
  Both the composer selector and `/model` use that same directory.
- Successful creation opens immediately when the exact returned ID is already
  in the Host-pushed native session catalog. A missing row still awaits the
  existing full-list refresh; a discovery failure does not navigate, retry or
  fall back. Native `sessions.retain` remains the unknown-ID gate. This avoids
  a redundant serial pull without bypassing Host persistence or model checks.
- Actual/selected Hermes model metadata populates its selector instead of the
  dsh default. Directory loading starts immediately and initially shows loading,
  rather than briefly claiming the wrong model. Load/selection failures surface
  through the native directory error/toast behavior. Scope disposal restores
  the modified fields and root disposal restores the resolver method.
- Model-control hiding is removed for pshermes sessions. dsh approval controls
  remain native for dsh-owned sessions; Hermes approval status remains read-only
  and unknown where native metadata is missing. Manual Hermes still hides dsh
  controls that cannot affect its runtime. No extra custom model picker is built.
- Native `uiWorkspace.restoreBlank` retries an unrecognized saved preset using
  Standard mode. For an owned Hermes draft this would overwrite ownership
  metadata before its first message. The scoped adapter checks the owner
  settings route and returns the already-published Hermes draft instead. A
  failed owner check refuses restoration; it does not fall back to dsh. Native
  restoration remains unchanged for ordinary dsh sessions. The default
  `startSession` method is also adapted, while explicit dsh menu creation calls
  the original method. All three method adapters restore their originals on
  disposal and are pinned-build workarounds, not new supported dsh contracts.
- `assets/pshermes.svg` outlines the supplied `Asset-2asset.svg` with its installed
  Instrument Serif Italic font, 200px size and -0.5px spacing. One-time HarfBuzz/
  fontTools extraction used an ephemeral uv environment; no app dependency was
  added. The original SVG/font were untouched. The asset needs no runtime font,
  script or external resource and supports light/dark themes.

## Native verification

The owned local profile maps its existing native selections explicitly:

```yaml
modelRoutes:
  deepseek-ai/DeepSeek-V4.1-Flash-1017:
    harness: dsh
    provider: river
  upstage/solar-mini4:free:
    harness: hermes
    provider: nous
    reasoningEfforts: [none, minimal, low, medium, high, xhigh, max]
```

These are local profile values, not universal defaults.

| Check | Evidence |
| --- | --- |
| Three-item root menu | Center-point hit tests in expanded/collapsed sidebars; `pshermes` text with zero image elements |
| New-session default | Native New Session button created model-routed `554d85e8…`; Ctrl+Alt+N created model-routed `513aa760…` |
| Explicit dsh override | DeepSeek Harness menu item still created ordinary `session-998b3e27-0ed0-42e7-ba21-dc26b9ea13d9` |
| Native selector reused for both owners | Stock ModelSelect CSS/module, menu root, provider-grouped radio items and searchbox; inspected screenshot `%TEMP%/pshermes-native-model-selector.png`; no model submenu in branding |
| Native search and keyboard | Search `solar` leaves the Hermes option; Escape returns to root then closes the selector |
| Native Effort menu | Both runtimes expose visible High/Max choices; same-ID changes and reload retention verified separately, without inference |
| dsh → Hermes selection | Stock selector created `session-pshermes-model-4f31b542-3d04-4ec3-ac63-f409f027e734`; it displays `upstage/solar-mini4:free` and retains Hermes ownership after browser reload while still blank |
| Hermes → dsh selection | Stock selector created `session-pshermes-model-0b211c53-8fd4-4d69-9833-fed8d9d09461`; it shows the mapped DeepSeek model and native approval controls |
| Hermes runtime/model previously verified | `session-pshermes-model-446f842a-de21-4718-b321-887e80886631` answered `PSHERMES-MODEL-HERMES-OK`; native metadata: solar model, provider nous, medium reasoning, smart approval, yolo false |
| dsh actual inference previously verified | `session-pshermes-model-45f5a19c-233c-417d-995d-700bec053753` answered `PSHERMES-MODEL-DSH-OK`; durable request header records provider river and exact configured DeepSeek model |
| Existing history | Saved replies and native IDs survived controlled Host restart without replay |
| Manual modes unchanged | Ordinary dsh retains its native controls; manual Hermes retains its wordmark and read-only settings |
| No implicit fallback | Unit coverage for missing mappings, wrong provider, invalid selectors, failure and mismatched native identities |
| Scoped lifecycle | Unit coverage confirms original directory fields, resolver and blank-restore methods are restored on disposal |

The selector correction was verified without sending additional inference
prompts. Earlier safe marker prompts requested no tools and did not include
the full expected reply string in the submitted text.

Two temporary empty verification drafts exposed native blank-restoration's
Standard-preset fallback before the guard was implemented. They sent no prompts
and their logs were left unchanged, not silently repaired or replayed. The fresh
guarded draft above retains its reserved owner after reload. An early dsh test
also exposed a missing flush argument; a strict mock now asserts the Session
argument. That failed attempt sent no prompt and used no fallback runtime.

## Checks and limitations

- Full installed-SDK and real-browser suite: **117 tests passed, zero skips**.
  Browser tests use existing persistent verification conversations and do not
  create sessions or send prompts during ordinary regression runs.
- Syntax and diff checks pass (LF/CRLF conversion warnings only). Latest active
  LSP probes of seven changed source files returned zero diagnostics but all
  timed out. **LSP clean status is unconfirmed**.
- The native default model must have an explicit mapping to enter pshermes mode.
  No model or harness is silently substituted if it is missing. A model visible
  in the native catalog without a routing entry is refused in pshermes mode.
- dsh's native selection operation also saves its default, just like the stock
  picker. Hermes overrides are per-session and never rewrite config.yaml.
- Table membership does not guarantee credentials, entitlement or availability.
  dsh validates through its controller; Hermes remains lazy until first send
  and can refuse unavailable model/provider combinations then. A preparation
  failure may leave an empty native draft. No prompts are automatically retried.
- Model changes open a new conversation without moving prior history or unsent
  draft text. This is not transparent runtime migration.
- Direct native model-selection RPCs are not intercepted. Session-directory
  adaptation also reaches the native `/model` UI, but this is not security or
  permission-policy enforcement. CSS and native-client method seams must be
  rechecked on dsh upgrades.
- Pi chat, model aliases, existing-history migration, delegation-wide mapping
  snapshots and cross-runtime permission editing remain unimplemented.
- The expanded brand trigger still sits inside dsh's `aria-hidden` wrapper; the
  rail alternative remains. Portal rendering fixes clipping, not that shell
  accessibility limitation.
- First-output and model-switch latency are measured separately in
  [the latency investigation](2026-10-23-latency.md). The catalog-aware fast
  path reduced median switching by about 0.60 seconds in both directions
  in three local samples each; it does not improve first-output latency.
- Authentication URLs/tokens and native credentials are not recorded here.
