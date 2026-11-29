# Central Model/Provider Configuration — Phase 1

[ADR-0137](adr/0137-central-model-provider-configuration-projection.md) is the specification. [Spec #18](https://github.com/eitaar/pshermes/issues/18) scopes this first implementation.

ChatGPT authentication is a separate guarded integration; see [managed authentication](central-authentication.md) for its current verification status, account commands, private Hermes home and recovery limits. The Phase 1 API-key behavior below does not override that contract.

## Delivered boundary

> Superseded: [ADR-0147](adr/0147-retire-native-model-distribution-and-the-direct-siwc-bridge.md)
> removed per-model distribution, the apply state machine and the direct SIWC bridge. What ships
> now is one loopback provider row per harness (Pi's row naming its default, Hermes' plus the
> `-chat` companion), one shared inference key, and publish-then-restart apply with write-side
> exclusion only. Read every per-model, exclusion, eligibility, native-reasoning-map and
> held-apply statement below as the historical record it is; `adr/0147` and
> `docs/STATUS.md` describe the current behaviour.

> Historical note: this page records the original Phase 1 stopped-runtime workflow.
> Startup and account surface now follow [ADR-0145](adr/0145-dsh-web-only-startup.md)
> (`dsh web` + dashboard Setup/publish/Apply); the validator-fail**closed** posture below is
> current, but CLI references are kept as history.

This is a **stopped-runtime workflow**, not a live configuration manager. One global `models.yml` and its adjacent canonical `.env` feed the existing native Pi, Hermes and dsh configuration. All inputs and projections must validate before any native output is published. A bad enabled credential, reference, native placement, exclusion/default, capability translation, native collision, YAML/JSON or native schema prevents publication; no old-registry fallback and no inference probe. Overview reports invalid input without exposing the files. Repair them on disk.

The existing Model–Harness Lookup Table remains part of this page's history. Native agent loops, picker UI, canonical histories and session management are not replaced. Generated syntax-valid files are **not evidence of Configuration Activation** or provider availability.

Existing installations remain unchanged until they explicitly adopt central mode. Once the adapter has `modelRegistryDir`, an unusable registry means inference is not mounted: an uninitialized/validation mount serves only the pshermes dashboard, and a stale mount holds admissions on drift. An absolute configuration directory keeps configuration status and account operations; a relative one mounts a diagnostic Overview only. Either way the Host serves the dashboard rather than crashing.

## Installation and first migration

1. Schedule downtime. Stop the pshermes Host and affected Pi/Hermes processes explicitly; finish active work first. Do not use this workflow against live runtimes. Phase 1 requires stopped runtimes as an owner acknowledgement and additionally refuses a discovered running Hermes singleton. It does not kill independent processes, coordinate races or prove that every external native process is idle.
2. Install the updated adapter package in the **existing intended dsh profile**. Resolve its declared YAML dependency (`npm ci --ignore-scripts` when developing this package). Do not change the owner profile to a different similarly named profile: session storage may be shared while provider/plugin configuration differs.
3. Make protected, user-owned backups of the native configuration and runner `.env` files. Some existing native files may already contain credentials; do not copy them into Git or paste their contents into reports. No automatic last-known-good restoration is delivered here.
4. Choose a dedicated configuration directory **outside your checkout** (for example `%LOCALAPPDATA%/pshermes` or `~/.config/pshermes`). Create `models.yml` from [the example](examples/central-models.yml) and replace all paths/provider/model/capability facts with your actual installation values.
   - `runtimes.pi.directory` is the native Pi agent directory (normally `~/.pi/agent`). The adapter supplies it to its Pi children without replacing extensions, tools or MCP configuration.
   - `runtimes.hermes.directory` must be the existing native Hermes home: the already configured `HERMES_HOME`, otherwise `%LOCALAPPDATA%/hermes` on Windows or `~/.hermes` elsewhere. No second Hermes installation/home is created.
   - `runtimes.dsh.configFile` must be the selected profile's `cordis.patch.yml` under `DSH_HOME/profiles/<profile>` (default `~/.dsh/profiles/<profile>`). Native locations are absolute. Symlinked publication locations and changing locations after ownership has been established are refused; relocation management is deferred.
   - The profile patch must already contain the enabled `pshermes-hermes-adapter` row. A bundle
     entry alone (`dsh.profile.bundles` in `package.json`) does not create the row the publish
     validates against — the row must exist in the profile's composed `cordis.patch.yml`, so
     follow [mounting the plugin rows](install.md#2-mount-the-plugin-rows) before the first
     publish.
   - If other bundle layers/overlays supply custom `llm-pi-ai` provider settings, first consolidate the effective provider settings into that profile's `llm-pi-ai` override. A native patch replaces a row's whole `config`; this workflow preserves that profile's existing fields, not hidden competing overlay authorities. Do not pass additional native configuration overlays through this launcher.
5. Put each provider API key **only** in `.env` beside `models.yml`, e.g. `EXAMPLE_API_KEY=<your-key>`. Never place real values in YAML. Restrict the canonical directory and files to your account (POSIX directory `0700`, `.env` `0600`; on Windows use an owner-only ACL). Exclude the canonical file, runner copies and private backups from version control. The repository also ignores dotenv and generated ownership artifacts.
   - Credential references must be dedicated secret-variable names, not runtime-location/loader controls such as `HERMES_HOME`, `NODE_OPTIONS` or `PSHERMES_*`.
   - Only adjacent `.env` values resolve registry references. An exported shell key cannot repair a missing canonical key. Empty/whitespace-only values fail.
   - POSIX preflight checks secret-file ownership and rejects group/other-readable canonical/native dotenv or auth-store inputs. Windows source ACLs remain the owner's responsibility; generated files receive restricted ACLs.
   - Dotenv entries are intentionally single-line `KEY=value`, optionally `export`, with quoted or unquoted values and comments. Duplicate keys, malformed entries and multi-line values fail instead of being guessed. Values containing both quote styles are not supported for native dotenv copies.
6. Keep per-model native placement via each model's `native` map and `exclude` list (see the [example](examples/central-models.yml)); `defaults.<harness>` names the default. The historical `modelRoutes` table below is retired: a `modelRoutes` key in `models.yml` is an unknown field and is refused.
   - Provider registry keys are stable lower-case namespaces; model dictionary keys are provider-scoped Canonical Model IDs. Provider API model identifiers are separate `model` values.
   - Optional provider `native: { pi: ..., hermes: ..., dsh: ... }` maps provider namespaces; otherwise the registry provider key is used. Hermes uses its native `custom:<namespace>` route spelling while the config provider dictionary uses `<namespace>`.
   - Reasoning values live in the model's capabilities (`capabilities.reasoning`) and optional per-harness `native.<harness>.reasoning` maps to native effort keys; unmapped values are not offered. No universal fallback ladder is supplied.
   - Native Pi/dsh/Hermes configuration does not offer a separate selector alias and provider wire-model ID through this integration. A differing per-model native alias is rejected; use a distinct provider namespace where representable. Never invent a wire model ID to bypass a collision.
   - Pi's stored `auth.json` credentials take precedence over `models.json`. Explicitly migrate/logout **managed provider entries only** before adoption; preflight refuses these shadow credentials rather than deleting them or using the old credential. Leave unrelated OAuth/auth entries alone.
   - dsh's native credential store (`DSH_HOME/.credentials.yaml`, or the native `credentials` row's explicit absolute path) also takes precedence over launch environment. Explicitly migrate only matching managed `refs` and `llm-pi-ai/<provider>` records out of that store; preflight refuses shadow credentials rather than deleting them. Keep unrelated records unchanged. Both native store input and Pi auth input participate in the pre-publication consistency check.
   - Known authentication headers in managed providers/models must be migrated to the canonical secret reference too. Managed capability fields in native `modelOverrides` are cleared in favor of the central model declaration; unrelated override fields survive.
   - Hermes legacy `custom_providers` entries that collide with managed provider names must first be migrated to its `providers` dictionary. Native legacy precedence must not shadow central configuration. Existing inline/command credentials in managed modern provider fields are cleared in favor of `key_env`; unmanaged providers remain unchanged.
7. Check the plan from the dashboard. With affected runtimes stopped, start `dsh web`
   and open the pshermes dashboard: an uninitialized or stale mount shows the Setup tab,
   whose publish runs the same pre-publication consistency check, validates installed
   Pi/dsh schemas via `validateNativeConfiguration`, and refuses shadow credentials
   rather than deleting them. Errors identify schema positions; parser/native exception
   values are redacted. Check-only is gone with the CLI; the Setup tab's publish is the
   gated equivalent. Correct `models.yml` and `.env` on disk.
8. Publish from the Setup tab with affected runtimes still stopped, then restart the
   Host so dsh adopts the generation:

## Projection and preservation

- Pi: `models.json`, per-runtime defaults in `settings.json`, and a runner-readable `.env`. Preserve unmanaged providers/models/settings and unowned fields within managed entries. Model API/base URL overrides are centrally owned too. The existing RPC launcher receives the same scoped environment and agent directory. Pi-style line comments/trailing commas are accepted; JSON output is reformatted and JSONC comments are not retained.
- Hermes: native `providers` and `model` defaults in `config.yaml`, plus its native `.env`. Explicit endpoint/transport/secret-reference fields win over native aliases or inline/command authentication. Preserve unrelated tools, MCP, provider/model entries and YAML nodes/comments. Model `context_length` is projected; capability metadata without a verified native representation (such as arbitrary effort maps and per-model input/output-limit metadata) is not fabricated or advertised. The registry retains those facts for other harnesses.
- dsh: native `llm-pi-ai` provider configuration and `agent-default-model` row in the existing profile patch. Preserve unrelated rows, providers, models, comments and `!!js` nodes. Reuse native service isolation to expose a read-only managed default: native session selection still executes, but its persistent-default save becomes a no-op in this centrally managed profile. The stock ModelSelect is unchanged.
- YAML aliases and nonstandard canonical tags are refused in this first slice. Native dsh `!!js` nodes outside managed changes are retained without executing them during preflight. Managed rows must be literally enabled; dynamic provider values that cannot pass the native schema without evaluation must first be consolidated into literals. Native Hermes managed providers must use dictionary model entries, not legacy list-form model metadata.
- Distribution defaults to all three runtimes; `exclude` narrows it. Every per-runtime default must reference an enabled eligible canonical model. Unsupported protocols/aliases, invalid references and native identity collisions fail preflight globally.
- Capabilities: declare text/image inputs, context/output token limits and the provider's actual reasoning values. `native.<harness>.reasoning` maps native effort keys to exact declared provider values. Pi/dsh may express these maps; Hermes currently supports only identity spellings for its session effort API. Unmapped values are not offered. Non-reasoning models get only the native off setting. Every enabled Pi-eligible model needs a nonempty reasoning map, even if its model-first route selects another Harness; an omitted map supplies the explicit native off default, but an empty map is rejected before publication. Pi's default thinking level is the first explicitly represented non-null level, otherwise off; no inferred universal effort ladder or downgrade is introduced.
- Keys go only to runtimes with an eligible model using that provider, never into YAML, diagnostics or ownership manifests. During a launcher-mediated start, dsh received a scoped launch environment and a derived `generated/dsh.env` alongside the registry; with the CLI gone ([ADR-0145](adr/0145-dsh-web-only-startup.md)), a directly started dsh resolves those references through the plugin's `credentials.resolve` override from its adopted generation's projection, and Pi/Hermes still get managed runner-visible copies preserving unrelated dotenv entries. A value the owner stores in dsh's own native credential store outranks the projection; deleting it returns resolution to the central projection, never to an ambient shell value. Canonical provider key names are also unset for excluded Pi/Hermes child environments before eligible values are supplied.
- `.pshermes-model-ownership.json` stores native target paths, owned field paths and managed environment key names **only**. It enables replacing/removing previously owned fields at a later stopped-runtime startup without deleting unrelated configuration. It is not an Active/Pending record, registry revision history or recovery snapshot. Do not delete it to bypass migration errors.
- Managed fields that would overwrite native values are planned as conflicts, but the Setup publish does not yet surface them as refusal reasons; treat generated output as authoritative only after a publish succeeds. Backups are operator-managed. Outputs are fully prepared first; each is staged on the same filesystem, synced and atomically renamed. POSIX mode is `0600`; Windows staging ACLs are restricted to the current user's SID **before secret bytes are written**. Unmanaged directory ACLs are not rewritten.
- Publication is **not a cross-file transaction**. If staging fails, no target is replaced; an OS failure during the rename sequence can leave some targets updated. A publish failure inside a running Host returns an HTTP error and the Host keeps serving the dashboard; the operator inspects the native files and retries. There is no pending-hold state to inspect any more (ADR-0147), and no automatic restoration/fallback is claimed. External writers racing after preflight are not made transactional.

## One provider, independent model routing

Do not split a provider into Harness-specific registrations such as `example-dsh`
and `example-pi` merely because the selected models run on different Harnesses.
With one chosen Example account/key, declare one `providers.example`, use canonical
model identities such as `example/deepseek` and `example/glm`, and choose execution
independently via each model's `native` placement (harness keys with optional
provider mapping) and `exclude` lists — the historical `modelRoutes` table shown
in old records was retired with the harness-selection change (ADR-0142):

```yaml
# historical record — this table shape no longer exists in models.yml
modelRoutes:
  deepseek-ai/DeepSeek-V4.1-Flash-1017:
    harness: dsh
    provider: example
  zai-org/GLM-5.3-Flash:
    harness: pi
    provider: example
    reasoningEfforts: [off, low, medium, high, xhigh]
```

The explicit **Pi** mode uses all models distributed to Pi, not only models whose
model-first placement prefers Pi. Its stock picker reads that Pi-eligible catalog;
selecting DeepSeek creates a fresh **Pi-owned** conversation, with exact Pi
reasoning options, instead of returning to DeepSeek's default dsh route. The
configured Pi default still applies when starting Pi without selecting a model.
Existing conversations are not rebound. In legacy mode without a central
registry, explicit Pi choices remain limited to explicitly configured Pi models.
The sidebar's harness menu picks the harness directly (ADR-0142); there is no
`pshermes` mode or global lookup table anymore.

Both models still project to all eligible runtimes under that one provider.
Changing these routes does not change the provider, credentials, model inventory
or per-runtime defaults. Omit provider `native` overrides when the common name
works; Hermes' `custom:example` spelling is native syntax, not a second provider.
Legacy native names must not be presented as additional canonical providers.

If existing native Example keys differ, explicitly choose the common credential
with the owner before consolidating; do not silently choose a billing account.
Back up native settings and preserve relevant unowned compatibility fields during
the stopped migration. The ownership manifest removes only previously owned
fields: explicitly migrate obsolete unowned alias settings too, rather than
leaving an incomplete shadow provider. Never rewrite stored native session
identities or histories to make a rename appear transparent. Sessions pinned to
a removed native provider may require a new conversation for further sends;
automatic history/session migration is not part of Phase 1.

## Editing after migration / failure recovery

Stop managed work and runtimes before editing or applying configuration in Phase 1. Edit the same canonical YAML and adjacent `.env`, then publish from the dashboard's Setup tab (uninitialized/stale mounts) or use the Overview's Apply (pending changes) to re-validate, repair all errors, and restart the Host so dsh adopts the generation. Pi and Hermes holds then clear through that same Overview Apply after the restart. Removed/excluded owned fields and scoped secret copies are withdrawn on that publish. Histories are not rewritten or deleted.

If a removed or excluded model retains manually added native fields, preflight
refuses with `withdrawn model retains unmanaged fields; explicitly migrate`.
No native file or ownership manifest is published.
Keep a protected copy of those fields and explicitly migrate them from the
withdrawn model before retrying the publish. The same policy applies
to Pi, Hermes and dsh: no silent deletion, automatic archive or incomplete
metadata-only native model. Managed-only withdrawals still remove normally.

If preflight fails, no native targets are changed. Do not start with a cached registry, temporarily disable validation or silently return to old native credentials. Repair the actual source. If publication fails, preserve evidence and manually reconcile target files and the ownership manifest before retrying. Do not treat old native processes/configuration as evidence of new activation.

## Intentionally not implemented

- **Phase 2:** Active/Pending/Drift records surfaced in the dashboard's Overview now exist; Setup and Apply report publication and activation separately ([ADR-0145](adr/0145-dsh-web-only-startup.md)); exact generation/startup association, safe explicit restart orchestration, retiring/historical model policy, last-known-good recovery and directory migration management remain deferred. No automatic restart, hot reload, automatic fallback or cross-runtime recovery transaction.
- The pshermes dashboard keeps Overview and conditional Setup. Registry editing is file-only. See [ADR-0144](adr/0144-online-account-operations-through-the-management-surface.md) and [ADR-0145](adr/0145-dsh-web-only-startup.md); no standalone/recovery WebUI or second application exists.
- No paid inference, provider credential-validity/reachability/entitlement test, automated owner-profile rollout, automatic native import or native session/history migration.

This bounded implementation does not claim all Q1–Q66 behavior. In particular, running-instance invalidation/rotation beyond the pending-hold admission gates is not enforced; operators use the publish/apply workflow above.

## Verification

The Node tests use disposable native directories and dummy credentials. The primary seam is registry → full preflight → publication → Host launch; failures assert no publication/launch. Existing model routing tests are unchanged. Optional installed checks validate Pi/dsh schemas, real Pi RPC startup without a prompt, Cordis service isolation and Hermes' native provider normalizer. Browser/inference verification is not needed for this slice and is not claimed.

```sh
cd packages/pshermes-hermes-adapter
npm ci --ignore-scripts
npm test
```

To enable installed checks, set `PSHERMES_DSH_ENTRY` to dsh's `lib/bin.js`, `PSHERMES_PI_CLI` to the pinned Pi 1.4.0 bundled CLI, and optionally `PSHERMES_HERMES_PYTHON`/`PSHERMES_HERMES_SOURCE` to the existing Hermes interpreter/source. These tests never use owner conversations or send an inference request.
