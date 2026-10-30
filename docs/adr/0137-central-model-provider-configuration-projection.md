---
status: accepted
---

# Centralize model and provider configuration, projecting managed settings into native runtimes

## Context

pshermes already uses an explicit Model–Harness Lookup Table for session routing (ADR-0030), maintains canonical managed secrets (ADR-0033), and projects central MCP registrations into each runtime's native configuration (ADR-0068). Model/provider definitions are currently also configured in native runtimes. A routing table by itself does not provision a model or provider, and an entry in the model selector is not proof that a runtime can invoke it.

## Decision (grilling Round 1, 2026-10-30)

1. **One canonical inventory.** pshermes owns model definitions, provider definitions, and declared model capabilities for centrally managed entries. It provides the authoritative input for model/provider configuration projections; native runtimes continue to execute inference through their own implementations.
2. **Distribute to compatible runtimes by default.** A centrally registered model is eligible for every compatible managed runtime unless that runtime is explicitly excluded. Distribution eligibility is independent of the model-to-harness routing preference. The compatibility proof and any capability translation are unresolved.
3. **Central ownership wins managed conflicts.** For entries explicitly owned by pshermes, the canonical definition takes precedence over conflicting native provider/model settings. Unmanaged native entries and settings are preserved. Conflicts must be visible and recoverable, rather than silently destroying unrelated configuration.
4. **No hot reload.** Changes to managed model/provider configuration and per-runtime defaults are staged and applied at runtime startup or at a **user-initiated explicit runtime restart**. pshermes must not restart an active runtime automatically or claim a queued change is already active. This extends the restart-boundary approach already accepted for MCP registrations (ADRs 0073 and 0077).
5. **Defaults are per runtime.** pshermes owns a distinct default model for each managed runtime; there is no mandatory single shared native default. The pshermes model-first selection and the explicit Model–Harness Lookup Table remain separate concerns.

Existing conversations retain their owning native runtime and canonical history. Updating the registry or applying a projection never silently migrates or rebinds their sessions. Central credentials continue to follow ADR-0033 and ADR-0066; this decision does not require plaintext secrets to be stored in the model catalog.

## Consequences and trade-offs

- Adding a compatible model once can provision Pi, Hermes, and dsh without duplicating managed provider definitions in each native config.
- Each adapter must translate the central model/provider/capability declarations into a native configuration it can actually support, while preserving unrelated local settings.
- Managed native changes require an explicit ownership boundary and drift/conflict reporting.
- Changes are intentionally not immediately available in already-running runtimes. A pending/active distinction is needed for accurate UI and routing.
- The Model–Harness Lookup Table remains the routing authority under ADR-0030; availability in a runtime's native catalog alone does not select that runtime.

## Open follow-up decisions (not settled here)

- Provider identity, native aliases and the compatibility-evidence requirements.
- The native dsh model picker currently persists a default model, which may conflict with centrally managed per-runtime defaults; ownership and write-back behavior are not yet determined.
- Validation and rollback when a projection fails for one runtime, including an unavailable default or missing credential.
- The full projection format, capability/effort conversion, secret references, and how per-runtime exclusions are represented.
- How to display pending configuration and active-generation versions when runtime restarts are staggered.

This ADR fixes the five product decisions above; it does **not** claim that model configuration distribution has been implemented.