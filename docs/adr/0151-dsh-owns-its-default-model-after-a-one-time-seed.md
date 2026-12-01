---
status: accepted
---

# ADR-0151: dsh owns its default model after a one-time seed

Status: accepted (2026-12-01). Supersedes [ADR-0145](0145-dsh-web-only-startup.md)'s clauses that
treat the `pshermes-managed-default` bridge rows and the `agent-default-model` isolate as
non-volatile managed rows pshermes must publish. [ADR-0146](0146-pshermes-serves-the-harnesses-from-a-local-provider.md)
and [ADR-0147](0147-retire-native-model-distribution-and-the-direct-siwc-bridge.md) stand.

## Context

pshermes wrote dsh's profile patch to own three things at once: the `llm-pi-ai` provider block, the
`agent-default-model` row, and the two bridge rows plus the isolate key that replaced dsh's own
`agentDefaultModel` service so a picker selection was never persisted. The projection therefore had
to keep the patch in sync, and a pshermes module existed only to suppress a native dsh behaviour.

The isolated PoC in `docs/research/2026-11-30-dsh-native-integration-poc.md` showed both are
unnecessary: a provider route registered at runtime reaches dsh's picker without any patch write,
and `agentDefaultModel.saveSelection()` persists a selection and restores it after a restart.

## Decision

dsh owns its default model. pshermes seeds it once, through dsh's own `configEditor`, only while the
`agent-default-model` row has no owner override; it never overwrites an existing selection and never
writes that row again. The seed names the picker group the live catalog publishes the model under,
decided from the Canonical Model Registry's declared connection authentication.

pshermes stops projecting dsh configuration entirely: no patch read, no `llm-pi-ai` row, no
`agent-default-model` row or isolate, no bridge rows, no generated dsh env file, and no dsh entry in
the ownership manifest. Native model validation goes with it. The plugin row itself still arrives
through the shipped bundle patch, as it does for any dsh plugin, and its configuration directory
comes from the documented environment variable and its default location.

A profile written by an older release is repaired once at startup: the two bridge rows and the
`isolate.agentDefaultModel` key are removed, so dsh's native default service returns now that the
modules behind those rows are gone. Nothing else in the patch is touched. Readiness loses the dsh
axis: `active` no longer means "the published bytes match the dsh patch".

## Consequences

- The owner may edit the profile patch as an ordinary dsh file; pshermes no longer treats it as
  projected output.
- A model chosen in dsh's picker becomes the default for new conversations. The domain glossary's
  blanket rule that a session selection never redefines a Per-Runtime Default Model now has this
  documented exception for dsh; Pi and Hermes keep the centrally designated default.
- `models.yml` still carries `defaults.dsh` as the seed value. Its `runtimes.dsh` entry is accepted
  and ignored so an existing file keeps loading.
- A Host that cannot seed (no `configEditor`, no default, or a refused write) reports a notice and
  keeps starting; the owner picks a model in the picker.
- Settings → Models still shows only persisted provider profiles, so a runtime-only route does not
  render there. That decision stays open and is not part of this change.
