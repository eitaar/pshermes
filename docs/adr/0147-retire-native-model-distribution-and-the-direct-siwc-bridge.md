---
status: accepted
---

# ADR-0147: Retire native model distribution and the direct SIWC bridge

Status: accepted (2026-11-26). Executes the retirement [ADR-0146](0146-pshermes-serves-the-harnesses-from-a-local-provider.md)
declared but did not complete, and supersedes [ADR-0145](0145-dsh-web-only-startup.md)'s
readiness state machine and live-apply clauses (its CLI removal stands unchanged). ADR-0137's
central-registry concepts — canonical identity, per-provider reasoning semantics, no
cross-provider fallback — carry over unchanged; what retires is the projection and
distribution machinery built on them.

Implementation status: **items 1-5 are shipped.** `0e5f156` moved the
native write to the loopback provider row, `8d55ee4` deleted per-model distribution, `key_cmd`
and the live dsh settings seam, and `fc243b9` deleted the bridge below. `9fb09b4` deleted the apply state machine (holds, generations, activation evidence, the drift
gate and the YAML-meaning comparison) and `e4c328c` deleted the work lease, leaving one refusal on
the write side and a single readiness axis.

## Context

ADR-0146 moved model provisioning to an independent local provider: pshermes owns every
upstream credential and the three harnesses point at one `http://127.0.0.1:<port>/v1`. It
declared that "model-addition config distribution, pending holds and live apply exist only to
retire", and gated the removal on real-SIWC relay and live-Host gates.

That retirement did not happen. `docs/STATUS.md` (2026-11-22) records why: "Pi and Hermes
still depend on the published native configuration; their stock pickers have not been
migrated." The per-harness projection therefore kept running beside the new route, and the
repository now pays for both:

- 1,394 source lines project the registry into four native formats (Pi `models.json`, Pi
  `settings.json`, Hermes `config.yaml`, the dsh profile) plus three env files and an
  ownership manifest, and the apply machinery around it (generations, activation evidence,
  pending holds, drift checks, a revision-checked live dsh settings write) exists to manage
  that projection.
- 621 source lines bridge SIWC directly into the harnesses so each could reach
  `api.openai.com` itself: dsh's `credentials.resolve` override and admission guard, Pi's
  `--extension pi-auth-extension` child path, and Hermes' `key_cmd` provider field.
- Two of those bridges are already unreachable in the installed route. `config.pi.
  centralAuthentication` is hard-coded `false` (`index.js`), and the dsh gate is gated on
  `referencedChatgptProviders(plan)`, which reads `plan.entries[harness]` — per-model entries.

The picker mechanisms that made the retirement safe are now proven in-tree:
`pi-local-models.js` re-registers a `pshermes` provider in the Pi child and answers its
`refreshModels` from the loopback listing, `hermes-local-models.js` serves one verified
provider-scoped listing to every owned view, and Hermes accepts an explicit unlisted model.
Picker grouping already derives from the model id prefix (`local-model-capabilities.js`), not
from projected rows.

## Decision

**The old path is deleted, not narrowed.** Five mechanisms go, and they go together, because
each one's trigger is another one's output:

1. **Per-model distribution.** `models.yml` survives as the connection registry — upstream
   base URLs, `apiKeyEnv` secrets, `auth: chatgpt`, per-provider reasoning semantics — and its
   per-model entries become *optional capability overrides*. A model the registry does not
   describe is served from the upstream catalog with the adapter's declared defaults
   (`defaultContextWindow`, `defaultMaxTokens`, `defaultInput`), which is already how
   `dsh-local-models.js` treats an unregistered id.
2. **What is still written natively.** One provider row per wire protocol per harness —
   Pi `providers.pshermes` in `models.json`, Hermes' `pshermes` row plus its `-chat`
   companion, dsh `llm-pi-ai.providers.pshermes` (whose `profile` schema requires
   `apiKeyEnv`, `displayName`, `api`, `baseURL`, `models`, `modelOverrides`; an empty
   `models: []` is valid) — plus each harness's default model, plus **one shared inference
   key**. No per-upstream `apiKeyEnv` written into harness env files, no `modelOverrides`, no
   ownership of native keys beyond that one key.

   **Amendment (2026-11-27, measured against Pi 1.6.1).** Pi's row cannot be model-free: its
   CLI resolves `--provider` and the configured default only from models some provider
   declares, and drops a provider row that declares none, so a Pi child started as
   `--provider pshermes --model <id>` exits at startup with `Unknown provider "pshermes"`.
   Neither a warm `models-store.json` nor `registerProvider` from an extension factory
   changes that when the registered list is empty (a factory-time registration with one
   declared model does resolve, so extension load is early enough; the catalog is not known
   that early). Pi's row therefore carries exactly one model row, the harness default, while
   every other model still arrives from the live catalog. Hermes and dsh keep the empty list,
   both measured on the real binaries.
3. **The apply state machine.** Generations, activation evidence, pending holds, drift
   checks, the revision-checked live dsh settings apply, and startup gating on drift are all
   removed. `readiness` reduces to one axis: is the loopback pointer row present for each
   harness? A per-model change no longer has a native write to wait for, so it no longer has
   a state to be pending in.
4. **The direct SIWC bridge.** `guardDshAdmission`, `installDshAuthentication`,
   `installDshHoldGate`, `native-auth.js`, `pi-auth-extension.js`, the `centralAuthentication`
   branches in `pi-runtime.js` / `runtime.js` / `pi-rpc.js`, and Hermes' `key_cmd` projection
   (with `hermes-auth-configuration.js` and `hermes-auth-helper.mjs`) are removed. SIWC access
   tokens exist only inside the Local Provider process. **`installDshManagedKeys` survives**:
   dsh's own resolution chain cannot see `generated/dsh.env`, and the registry schema requires
   an `apiKeyEnv` reference, so the local inference key must still be answered through the
   resolve override. This is the one retained override, and it exists for one secret.
5. **The work lease.** `withRuntimeWork` and its thirteen call sites are removed. Exclusion
   moves to the write side: the connection-mutation route refuses while a turn is running
   instead of every reader consulting a shared `applying` flag. In-flight inference is already
   safe because `registerLocalSender` captures the published collection when it prepares a
   call.

**A signed-out account is not refused before dispatch.** With the bridge gone there is no
dsh-side place to put such a refusal; the Local Provider answers `401`/`503` and the turn
ends with that error. ADR-0146 Q4's "no silent fallback to a different billing identity" still
holds — nothing reroutes to another credential — and this **amends** the `CONTEXT.md` claim
under Routine Managed OAuth Renewal that renewal failure "blocks pending dispatch without
replay": the failure now surfaces after dispatch, as a provider error.

**Existing installs are upgraded by hand, and nothing is deleted for them.** Publication is
re-run from the dashboard; previously owned model rows and per-upstream `apiKeyEnv` entries are
left in place, listed with manual removal steps, and never removed automatically. Deleting
rows the owner may have edited is a data-loss risk that outweighs a stale picker entry, and the
ownership manifest is read-only from here on. Consequently the uninstall path also does not
delete anything; it reports what was written and what remains.

**The dashboard keeps Overview, Setup and the orphan list.** Pending, generation, drift and
per-runtime state panels are removed with their data sources.

## Consequences

- Roughly 2,042 source lines are deleted (measured file inventory) against roughly 245 new
  lines for the pointer projection, the orphan list and the write-side exclusion; the net
  figure depends on consolidation not yet designed. Test surface shrinks by roughly a quarter,
  concentrated in the projection and admission suites.
- These `CONTEXT.md` terms lose their referent and must be retired or rewritten: Pending Model
  Configuration Change, Pending Model Configuration Generation, Configuration Activation,
  Activation Generation Evidence, Failed Application Admission Hold, Managed Model
  Configuration Drift, Model Admission Hold, Drift-Affected Session Hold, Pre-Dispatch Drift
  Check, Indeterminate Drift State, Safe Runtime Restart Boundary, Per-Runtime Model
  Configuration State, Active Model Catalog, Last-Known-Good Model Configuration, Pending
  Credential Rotation, Native Model Mapping, Model Configuration Projection, Model Distribution
  Eligibility, Native Model Identity Collision, Runtime-Specific Model Alias, Secret-Only
  Registration Repair, Key-Scoped Secret Edit, Last-Writer-Wins Registry State, Retiring Model,
  Managed Model Withdrawal, Startup Configuration Preflight.
- The published-identity fingerprint, which proved a generation had been adopted, disappears
  with generations. Nothing replaces it: adoption stops being a fact worth proving when the
  only thing written is a pointer to a catalog read at request time.
- `hermes-model-routes.js` becomes questionable. It registers route metadata so dsh's image
  admission can resolve the `custom:<namespace>` provider name Hermes-owned sessions use. If
  the loopback route lets those sessions name a provider dsh already knows, it goes too; that
  is unverified and must be measured rather than assumed.
- Model capability declarations move from "required for every distributed entry" to "an
  override for models whose upstream listing omits what pshermes needs". An install that
  never declares them runs on defaults, which is a behaviour change for installs that relied
  on declared context windows.
- A first-run install still needs one native write per harness, so the dashboard's Setup
  route survives; what dies is the *repeat* publication the apply machinery managed.
