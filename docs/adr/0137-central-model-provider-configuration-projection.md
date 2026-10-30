---
status: accepted
---

# Centralize model and provider configuration, projecting managed settings into native runtimes

## Context

pshermes already uses an explicit Model–Harness Lookup Table for session routing (ADR-0030), maintains canonical managed secrets (ADR-0033), and projects central MCP registrations into each runtime's native configuration (ADR-0068). Model/provider definitions are currently also configured in native runtimes. A routing table by itself does not provision a model or provider, and an entry in the model selector is not proof that a runtime can invoke it.

## Decision (grilling Round 1, 2026-10-30)

1. **One canonical inventory.** pshermes owns model definitions, provider definitions, and declared model capabilities for centrally managed entries. It provides the authoritative input for model/provider configuration projections; native runtimes continue to execute inference through their own implementations.
2. **Distribute to supported runtimes by default.** A centrally registered model is eligible for every supported managed runtime unless that runtime is explicitly excluded. Distribution eligibility is independent of the model-to-harness routing preference. The support/compatibility trust assumption and capability translation are further clarified in Round 2.
3. **Central ownership wins managed conflicts.** For entries explicitly owned by pshermes, the canonical definition takes precedence over conflicting native provider/model settings. Unmanaged native entries and settings are preserved. Conflicts must be visible and recoverable, rather than silently destroying unrelated configuration.
4. **No hot reload.** Changes to managed model/provider configuration and per-runtime defaults are staged and applied at runtime startup or at a **user-initiated explicit runtime restart**. pshermes must not restart an active runtime automatically or claim a queued change is already active. This extends the restart-boundary approach already accepted for MCP registrations (ADRs 0073 and 0077).
5. **Defaults are per runtime.** pshermes owns a distinct default model for each managed runtime; there is no mandatory single shared native default. The pshermes model-first selection and the explicit Model–Harness Lookup Table remain separate concerns.

Existing conversations retain their owning native runtime and canonical history. Updating the registry or applying a projection never silently migrates or rebinds their sessions. Central credentials continue to follow ADR-0033 and ADR-0066; this decision does not require plaintext secrets to be stored in the model catalog.

## Additional decisions (grilling Round 2, 2026-10-30)

6. **Session selection must not rewrite a managed default (Q6 A).** Choosing a model through the pshermes-controlled model picker is a session-level decision. A per-runtime default can be changed only through pshermes' central configuration management. This is a desired future behavior, not a claim that native dsh selection already respects it: dsh's current native `selectModel` persists the native default. The implementation must separate the selection side effect without replacing the stock UI or silently drifting the central default. Unmanaged external native CLI calls are not claimed to be intercepted.
7. **Stable canonical identities with native mappings (Q7 A).** pshermes assigns one stable model identity in the global registry and maps it to the corresponding provider/model identifiers used by each supported native runtime. Native aliases do not become separate canonical models. How aliases are declared, verified and migrated remains an implementation decision.
8. **Trust the supported harness set (Q8).** pshermes supports only harnesses assumed compatible with its configuration-distribution contract. Therefore it does not require proactive per-model, per-harness compatibility probing or capability discovery as a distribution gate. Distribute to all supported harnesses unless explicitly excluded. Adapters still must emit syntactically valid native configuration and report unsupported representation/configuration failures; the assumption does not guarantee a provider's credentials, entitlements, API behavior or inference availability.
9. **Failure isolation per runtime (Q9 A).** Project and apply each harness' managed model configuration as a unit, preserving its last known-good configuration if that harness' validation or preparation fails. Other harnesses may successfully adopt the new registry generation. Never describe partial rollout as universal success. The exact rollback/recovery path for failures discovered *after* a native runtime has started remains unresolved; this decision does not promise an unverified crash-safe rollback mechanism. Existing multi-runner MCP-removal transaction requirements are unchanged.
10. **One global registry (Q10 A).** Model and provider definitions are installation-wide, with no workspace-scoped registry or workspace-specific model/provider override layer. This does not change workspace selection or the separate Model–Harness Lookup Table.

## Relationship to existing decisions

ADR-0030 remains the routing authority, including its fail-closed missing-route behavior and established-session affinity. However, the existing implementation detail where dsh's native picker updates its persistent default conflicts with Q6; this new decision explicitly supersedes that *side effect for pshermes-managed model selections*, without superseding the stock picker UI or claiming the code is already changed. The per-runtime default may be staged for a user-initiated restart, whereas a session choice must not mutate that staged/default authority. ADR-0033 owns managed secrets, and ADRs 0068/0073/0077 continue to govern MCP distribution and restart. Their special removal/quarantine safeguards are not weakened by the independently applied model projections.

## Consequences and trade-offs

- Adding a model once can provision all supported Pi, Hermes and dsh runtimes by default, without duplicating managed provider definitions in each native config.
- Each adapter must translate the central model/provider/capability declarations into a native configuration it can actually support, while preserving unrelated local settings.
- Managed native changes require an explicit ownership boundary and drift/conflict reporting; session-local model selection must not change a managed default.
- Changes are intentionally not immediately available in already-running runtimes. Each harness can retain a different active generation and a pending update, including when another harness has successfully applied it.
- The Model–Harness Lookup Table remains the routing authority under ADR-0030; availability in a runtime's native catalog alone does not select that runtime.

## Open follow-up decisions (not settled here)

- Canonical/native alias declaration, change/migration semantics, and the exact representation of provider identities.
- Implementation seam for session-only dsh model selection that prevents the current native default write-back without replacing the stock model selector; handling of direct external native CLI writes.
- The precise native configuration validation, restart-time verification and recovery when failure occurs *after* activation; missing/invalid default and credential behavior.
- Provider protocol and capability/effort translations, secret references, and the syntax/ownership of per-runtime distribution exclusions. No proactive cross-harness compatibility probe is required.
- Display of pending and active model configuration per runner, plus routing behavior when a centrally registered model is not yet active on its chosen runner.

This ADR fixes the ten Round 1–2 product decisions above; it does **not** claim that model configuration distribution, session-only dsh selection, or per-runtime atomic application has been implemented.