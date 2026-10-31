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
- No Phase 3 dashboard/editor, browser acceptance, real Hermes startup, provider
  authentication/entitlement check, paid inference or live installation claim.
