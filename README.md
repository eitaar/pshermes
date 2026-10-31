# pshermes

A **model-driven** local agent workspace: choose a model, and pshermes selects its harness from an explicit model–harness mapping. **Hermes**, **Pi**, and **dsh** retain their native agent loops and conversation histories; pshermes is a coordination mode, not another harness.

**First milestone:** use the existing **dsh WebUI** to talk to **Hermes**, then have Hermes delegate tasks to **Pi** or **dsh** through a thin pshermes Control Plane.

See [current implementation status](docs/STATUS.md) for delivered features,
preview-only changes and remaining UI gaps. Historical verification reports
below retain the evidence from their individual slices.

See [MVP implementation scope](docs/MVP.md), [ADR-0132](docs/adr/0132-prioritize-hermes-first-dsh-and-pi-vertical-slice.md), and the [domain glossary](CONTEXT.md).

The WebUI dropdown offers **pshermes** (model-first routing), **Hermes**, **Pi**, and **DeepSeek Harness** (explicit runtime choices). Configured dsh/Hermes/Pi models can start new conversations; an unmapped model never falls back to a guessed harness. The bounded local PoC also creates Hermes conversations, streams replies with thinking/tool history, resumes the same native conversation after a Host restart, supports Stop, and keeps ordinary dsh sessions working. See [verification and limits](docs/verification/2026-10-22-new-hermes-conversations.md). Hermes conversations show read-only native approval metadata rather than misleading dsh permission controls; this uses a pinned-UI CSS workaround, not permission enforcement ([verification](docs/verification/2026-10-23-hermes-settings.md)). Pi-owned chat is now available as a local preview over native Pi 1.4.0 RPC, with the stock model/effort selector, Stop, reasoning and tool history ([verification and limits](docs/verification/2026-10-23-pi-webui.md)). Cross-runtime history migration, permission editing, and Hermes delegation to Pi/dsh are **not yet complete**; this is not production-ready.

## Central configuration (Phase 1)

Opt in to the [central Model/Provider Registry startup workflow](docs/central-model-configuration.md)
for one YAML inventory, adjacent `.env`, strict preflight and native Pi/Hermes/dsh
projections. Use its `pshermes` startup entry point with stopped runtimes; a
configuration defect refuses startup rather than falling back to native settings.
Migration is explicit. Runtime generation/restart/recovery management (Phase 2)
and the WebUI dashboard (Phase 3) are not included.

## Model-driven dropdown

Set `modelRoutes` in the `pshermes-hermes-adapter` plugin configuration:

```yaml
modelRoutes:
  your-dsh-model-id:
    harness: dsh
    provider: your-configured-dsh-provider-id
  your-hermes-model-id:
    harness: hermes
    provider: your-configured-hermes-provider-id
  your-pi-model-id:
    harness: pi
    provider: your-configured-pi-provider-id
    reasoningEfforts: [off, high] # Declare only levels accepted by this provider/model.
```

Keys and provider IDs must match the native runtimes exactly. No routes are
inferred when the table is absent. Choose **pshermes** to start with the native
dsh default model (which must be mapped), then use **dsh's standard composer
model selector** to choose another model. There is no custom model submenu in
the brand dropdown. Its native model list/search/keyboard behavior is reused;
configured Hermes models are included for pshermes conversations. Model changes
start a separate conversation; existing history is never moved or replayed to
another harness. **Effort-only changes keep the current conversation**. dsh
uses its native model capability metadata; a custom provider must declare the
levels it actually supports. Hermes routes can declare `reasoningEfforts`
(for example `[low, medium, high]` only when that exact provider/model supports
those values). The stock Effort menu applies these per session and verifies
Hermes's reported value, without rewriting its global configuration. Pi routes require an explicit nonempty effort list, use `off` rather than Hermes's `none`, and apply it only to that Pi session. Pi CLI sessions stay in Pi's native store; no cached transcript is replayed. See
[effort-selector verification and configuration](docs/verification/2026-10-23-effort-selector.md).
The selected mode keeps the pshermes wordmark while the native owner remains
dsh, Hermes or Pi. **New Session** and its keyboard shortcut default to pshermes in
the current workspace. The dropdown's pshermes item is plain text; the top-left
wordmark is unchanged. Explicit Hermes/dsh choices remain available, and requests
that explicitly name a native preset or initialize a native draft retain their
native behavior. An unmapped default model produces a notification, not a dsh
fallback. Existing conversations are not converted.

Hermes receives a per-session model/provider override; its global config is not
changed. dsh uses its native model-selection operation, which also saves the
native default, just like its own model picker, **in legacy mode**. The optional
central startup workflow suppresses that persistent-default side effect while
retaining native session selection. The native `/model` UI uses the
same pshermes selection path; direct model-selection RPCs are not intercepted.
The client integration adapts pinned dsh model-directory, blank-restore and
new-session methods, not the ModelSelect UI or the native inference factory. See
[model-routing verification and limits](docs/verification/2026-10-23-model-driven-mode.md).
Measured first-output and model-switch delays are separated in the
[latency investigation](docs/verification/2026-10-23-latency.md).
The committed build also passed real dsh/Hermes Stop, idle Host restart,
effort retention and post-restart inference checks
([lifecycle checkpoint](docs/verification/2026-10-23-lifecycle-checkpoint.md)).
An active-generation Hermes Host crash now restores the observed text from a
bounded display checkpoint, labelled **outcome unknown** rather than a completed
answer. Uncertain input stays blocked without replay; the owner can explicitly
abandon that turn, which keeps the labelled prefix, records it as abandoned by
the user rather than delivered, and lets the same native conversation continue
([crash checkpoint and limits](docs/verification/2026-10-23-active-host-crash.md),
[discard and limits](docs/verification/2026-10-23-unknown-outcome-discard.md)). Hermes and Pi conversations also see the same local skill catalog as native dsh, including each runtime's own skill library, and a `/name` gesture reaches the external model as skill instructions ([skill catalog, runtime commands and limits](docs/verification/2026-10-24-skill-catalog-for-external-runtimes.md)).
