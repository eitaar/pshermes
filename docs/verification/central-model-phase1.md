# Central Model/Provider Configuration — Phase 1 verification

## Scope and source

Design PR #17 was already squash-merged as `a9ae1d1` before implementation.
Only the glossary and ADR-0137 were in that PR. Implementation starts from that
`main` commit on `feat/central-model-config-phase1`, tracked by
[spec #18](https://github.com/eitaar/pshermes/issues/18).

The initial verification below used disposable native/config directories and
dummy credentials. That initial run did not modify or deploy the owner's native
profile. A later explicitly authorized rollout exposed the composition issue
recorded in the follow-up below. The owner's original worktree changes remain
outside this implementation branch. ADR-0137 remains authoritative; this report is evidence,
not a replacement architecture decision.

## Tests executed

On Windows with Node **24.20.0**, the installed dsh SDK, pinned native Pi
**1.4.0**, and the existing Hermes Python/source:

```sh
PSHERMES_DSH_ENTRY='<installed dsh>/lib/bin.js' \
PSHERMES_PI_CLI='<Pi 1.4.0>/dist/bundle/cli.js' \
PSHERMES_HERMES_PYTHON='<existing Hermes interpreter>' \
PSHERMES_HERMES_SOURCE='<existing Hermes source>' \
node --test packages/*/test/*.test.js
```

**327 total; 317 passed; 0 failed; 10 skipped; 0 TODO.** Skips are existing
opt-in browser cases, not passing coverage. No live-provider inference or
owner-profile rollout was performed. Broader Pi regressions use the repository's
existing offline/scripted fixtures.

The new startup/projection regressions and unchanged routing tests cover:

- Complete parse/reference/default/credential/capability/native-identity preflight.
- Global refusal before publication/Host launch for malformed YAML/JSON/dotenv,
  unknown fields/protocols, absent or whitespace-only credentials, invalid
  references/defaults/routes/exclusions, collisions and unrepresentable aliases
  or effort maps. Matching shell credentials never repair absent canonical keys.
- Real CLI nonzero failure without executing its Host entry; successful native
  schema-validated `--check` is read-only, redacted and explicitly says Not Active.
- A successful startup boundary publishes before handing only eligible central
  keys to the existing Host launcher; already-running Hermes, missing stopped
  acknowledgement, wrong profile/home or invalid native schema refuses writes.
- Native Pi/dsh schema acceptance and real Pi RPC `get_state` after loading the
  generated custom provider/model/default. No prompt is sent.
- Hermes native provider normalization of the generated configuration data;
  this is not a full `serve`/gateway startup or provider-reachability test.
- Installed Cordis isolation/bridge composition: the root managed-default service
  reads the isolated native default but cannot invoke its persistent writer.
- Preservation of unrelated providers/models/tools/default fields/environment
  keys, native comments and dsh `!!js` expressions outside managed changes.
  A regression first reproduced equal-text managed `!!js` nodes remaining
  executable; controlled fields now always become literal YAML nodes while
  unrelated expressions remain intact.
- Native endpoint/transport/inline-command-auth precedence, Pi `auth.json` and
  dsh credential-store shadowing, known authentication headers and managed
  `modelOverrides`. Conflicts cannot silently select old credentials or metadata.
- Managed replacement/withdrawal and ownership-only manifest contents,
  idempotent publication, scoped secrets, input-change refusal, failed staging
  and temporary-file cleanup. Windows publication uses current-user-only ACLs
  before writing secret bytes. POSIX permissions are implemented but were not
  independently exercised on a POSIX machine in this run.

`git diff --check` passes. The active changed-path LSP probe had no new language
errors, but one push-only result was inconclusive. Auxiliary rules retain style
hints and a pre-existing Semgrep warning at Hermes' `spawn(binary, ...)`: that
trusted installation-config executable path was already present, is not read
from the registry, and is spawned without a shell. No blanket LSP/security-clean
claim is made.

## Native composition follow-up

An explicitly authorized native startup exposed a gap in the initial tests:
update-only patch rows do not add plugins to dsh's composed tree. Isolating the
native default without inserting its two bridge plugins left `sessionController`
pending and pshermes routes unavailable. The failed candidate was stopped;
there was no fallback to legacy configuration and no inference submission.

The fix emits actual `insert` patches and also promotes older generated
update-only bridge rows. A regression checks the public generated patch; an
installed `dsh --dump-config` regression checks real composition, including the
repair path. Both tests failed before the fix and pass after it. The latest full
package run is **328 total, 318 passed, 0 failed, 10 browser skips, 0 TODO**.
Live rollout must additionally verify actual service activation, authenticated
routes and rendered UI before being reported ready; composition alone is not
that evidence.

## River identity consolidation follow-up

The initial owner migration incorrectly split one River provider into canonical
`river-dsh` and `river-pi` entries and exposed native names `river`,
`pshermes-river-pi` and `custom-river-ai` in the stock picker. The different
existing keys explained the migration choice but did not justify making Harness
selection part of provider identity. The owner explicitly selected the existing
dsh River key as the shared credential.

The correction is configuration-only: existing registry projection and routing
already support one `river` provider, two provider-scoped models and independent
DeepSeek → dsh / GLM → Pi routes. No production module, replacement picker,
dependency or new service was needed. Added regressions verify both models
project to all three runtimes with one credential, changing only routes leaves
the provider/model projections unchanged, and model selection chooses different
Harnesses without changing provider identity.

The latest full installed-package run passes **330 total, 320 passed, 0 failed,
10 browser skips, 0 TODO**. An explicit real-browser check was performed separately
against the owner's authorized PR #19 preview; those ten opt-in tests remain skips.

Owner-preview evidence:

- Protected backups of 15 configuration/input files before any owner edits.
  Isolated copies passed installed native-schema validation and idempotent
  publication before stopping the Host.
- Fresh authenticated session listing confirmed no running work before the one
  explicit stop/restart. Windows task-tree termination reported already-exited
  descendants; target process absence and port 3080 closure were checked before
  publication, rather than treating its exit status as proof of a safe stop.
- All three managed projections use `river` (Hermes route spelling
  `custom:river`) and one adjacent credential reference. Old managed aliases
  were removed; Pi's legacy compatibility metadata was retained under `river`.
  Unrelated native models/providers/settings remain preserved.
- After restart, authenticated native catalog and pshermes routes show one River
  group and `provider: river` for both model routes, without catalog failures.
- Fresh dsh and Pi sessions were created without changing the managed default.
  The actual native Pi child reached ready with River / GLM / Off; no prompt or
  provider-inference request was submitted.
- In the rendered pshermes picker, one `river` group contains both models.
  Selecting GLM opens a Pi-owned conversation and displays GLM / Off, without
  requiring a separate provider or manual Harness selection.
- All 91 pre-migration Pi display history prefixes were preserved. Strict
  read-only validation also passed after the rollout. Standalone Pi
  `models.json`, `settings.json` and `auth.json` remained byte-identical.

Private backup, credential-comparison and browser evidence stays outside Git.
The installed production code remains immutable `0137231`; this follow-up adds
tests, terminology and migration guidance. PR #19 remains unmerged. Existing
sessions retain their historical native provider identity; a removed alias can
require a new conversation for further sends. No history rewriting, implicit
rebinding, paid inference, provider authentication check, full Hermes serve
startup or generation-correlated Configuration Activation is established.

## Explicit Pi model-selection correction

Provider consolidation did not fix a separate existing routing bug: the explicit
Pi mode still fetched the global model-to-Harness catalog and sent a DeepSeek
selection to the model-first creation endpoint, which chose dsh. The owner
reported that exact WebUI path. An installed-client reproduction and two new
client/owner-endpoint regressions failed before the correction.

The fix keeps the stock selector and separates its data/action path by mode:

- Explicit Pi reads a Pi-eligible catalog derived from the central native Pi
  projection, with exact native reasoning options. It does not inherit dsh-only
  models from the native dsh catalog or require a global Pi routing preference.
- Its validated existing Pi creation endpoint accepts the selected model and
  effort, derives the provider server-side and creates a new `session-pshermes-pi-`
  view. Unknown models, arbitrary providers/Harnesses and unsupported efforts
  are refused before publication. Existing views/histories are never rebound.
- Pi-owned mounts and effort changes use that same eligible model table. Starting
  Pi without choosing a model still uses its central default GLM, not whichever
  model happened to be first in the distributed inventory. Model-driven
  pshermes routing remains unchanged: DeepSeek → dsh, GLM → Pi.

The full installed-package suite passes **332 total, 322 passed, 0 failed,
10 opt-in browser skips, 0 TODO**. Changed-path diagnostics retain style hints
and inconclusive push-only checks; this is not a blanket clean-LSP claim.

Authorized idle-only deployment uses immutable production commit `c5cd9e6`;
all 37 installed adapter files match its source. Native preflight remains
idempotent without modifying the central key/model definitions. Authenticated
checks verify Pi catalog membership, DeepSeek native ready / River / Off,
High → Off changes and invalid-selection refusal, without sending a prompt.
The separate real-browser reproduction now succeeds: choose **Pi**, choose
River DeepSeek in the stock selector, observe the mode still Pi and Pi RPC
ready. The actual browser-selected session's settings report River / DeepSeek /
Off / ready. All 95 pre-restart Pi display history prefixes remain preserved;
all 99 current mapped display logs pass strict read-only validation. Standalone
Pi configuration is unchanged. No inference, provider reachability test, history
migration or generation-correlated Configuration Activation is claimed.

## Independent review corrections (source only)

Independent Standards and Spec reviews of `a9ae1d1...4cc47fd` reported three
unique P1 findings. Parent-run disposable proofs reproduced all three without
owner-file changes or inference. The correction scope and evidence are:

1. **Empty Pi reasoning map:** preflight previously accepted a Pi-eligible
   default with `native.pi.reasoning: {}` when its model-first route used dsh;
   native schemas accepted it, but Pi startup had no allowed effort. Every
   enabled Pi-eligible model now requires a nonempty map. An omitted map still
   gives the explicit off default. Excluded Pi projections need no usable map.
   The startup-boundary regression failed before the fix and now verifies
   refusal before publication or Host launch.
2. **Inherited excluded credentials:** the Host previously retained registered
   providers' excluded/disabled credential references from its inherited shell
   environment. Launch now removes those references first and supplies only
   eligible dsh values, preserving unrelated variables and the parent object.
   Windows comparison is case-insensitive. The regression failed before the fix
   and now covers excluded, disabled, stale, mixed-case and shared references.
   This is scoped removal of registered variables, not a claim that every
   arbitrary or formerly registered shell secret is filtered.
3. **Withdrawal with unowned fields:** removing owned fields such as Pi's model
   `id` could leave an invalid metadata-only entry. The owner chose explicit
   conflict refusal rather than automatic deletion or archival of manual data.
   Preparation now detects retained unowned fields for removed/excluded models
   and returns redacted migration guidance before any native publication.
   Six cases cover Pi/Hermes/dsh and removal/exclusion. Native files and the
   ownership manifest stay byte-identical on refusal; explicit manual migration
   permits schema-valid withdrawal and idempotent publication. Clean withdrawals
   and preservation of metadata on models that remain managed still pass.

The fresh full installed-package suite passes **340 total, 330 passed,
0 failed, 10 opt-in browser skips, 0 TODO** on Windows. Installed Pi/dsh schemas,
Pi RPC without inference, Cordis composition and Hermes normalization remain
covered. `git diff --check` passes. Active changed-path diagnostics retain an
existing prototype-pollution scanner warning in the guarded `set` helper and
inconclusive push-only results; no blanket clean-LSP claim is made.

These fixes have not been deployed over the working immutable `c5cd9e6` preview.
No live restart, owner-configuration changes, browser acceptance rerun or
provider inference was performed for this correction. The revised diff has not
yet had a second independent review; the previous review's merge block is not
silently converted into independent approval.

## Delivery limits

- This is an explicit **stopped-runtime startup** workflow, not a live apply API.
  The operator acknowledgement is not a race-free idle proof. Independent native
  processes are never killed. Native installation overrides must be consolidated
  as explained in the [migration procedure](../central-model-configuration.md).
- Configuration Syntax Validation is not Configuration Activation. Generation
  association, Active/Pending/Failed/Drift tracking and admission after live edits
  are Phase 2, not delivered evidence. The existing static `modelRoutes` catalog
  has not been replaced with a proven Active Model Catalog.
- Native model alias and routing-ID limitations are rejected/documented rather
  than hidden behind fabricated wire identifiers or implicit provider fallback.
- Outputs are staged first and individually atomically replaced; failure during
  the multi-file rename sequence can require manual reconciliation. There is no
  last-known-good transaction/recovery or automatic restart/retry.
- No Phase 3 dashboard/editor, full browser acceptance matrix, real Hermes
  startup, provider authentication/entitlement check or paid inference. The
  bounded owner-preview checks above are not generation-correlated activation.
