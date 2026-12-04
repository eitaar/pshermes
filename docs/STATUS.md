# Current implementation status

## A fresh install reaches its first reply from the WebUI (2026-12-04)

The repository root is now an installable dsh bundle, so a profile needs no hand-written file, no
second terminal and no manual model row. Two changes made that true; both are on `develop` and
verified on dsh 0.2.2-rc.5.

- **One bundle.** `dsh plugin --profile web add <git address>` records `@pshermes/pshermes`, which
  mounts the `pshermes-session` row then the `pshermes-hermes-adapter` row and ships the three
  packages as source. The adapter's `@pshermes/provider` dependency is a local path, not the
  unpublished registry version (`cd4ef7f`).
- **The dashboard creates its own store.** `setup/initialize` writes `models.yml` for the account
  already signed in — the loopback row, that account as the `chatgpt` provider, and the plan's first
  chat model as every harness default — plus one generated `LOCAL_INFERENCE` key. The Host then
  serves that loopback itself on the declared port (`packages/pshermes/src/serve.js`, shared with
  the CLI). Publication stays an explicit step, and dsh still adopts it on the next Host start.

A registry also exposed a boot defect, now fixed: dsh's own configuration editor waits for the
profile the plugin is mounting, so seeding `agent-default-model` during the mount left the Host
with a bound port and no printed URL. The seed runs past the mount, and the loopback's first
catalog read is bounded in the background.

Measured live on a disposable profile: install, real ChatGPT sign-in, initialize, publish, restart
printing its URL in 16 s, the real SIWC catalog on the loopback, and one reply turn in the WebUI
(`Reply with exactly: pong` → `pong`, 4 s). [Verification record](verification/2026-12-04-first-run-webui.md).

What this does not establish: installing from `github:eitaar/pshermes` in a public, unauthenticated
environment. The same install was verified through a GitHub ref with the local credentials and
from a local Git path; the public path is untested until the repository is public.

## ADR-0147 complete: the harnesses read the loopback row (2026-11-26)

[ADR-0147](adr/0147-retire-native-model-distribution-and-the-direct-siwc-bridge.md) is
shipped in full. All five items landed as `0e5f156` (declaration-driven provider), `8d55ee4`
(no per-model distribution, no `key_cmd`, no live dsh settings seam), `b3112c9` (no direct
SIWC bridge), `9fb09b4` (no apply generations, activation evidence or pending holds) and
`e4c328c` (no work lease).

What that leaves:

- **One native write per wire protocol per harness.** Pi gets `providers.pshermes` and
  Hermes gets its loopback row plus the `-chat` companion. dsh gets no write at all: pshermes
  registers its provider in the Host at runtime, seeds `agent-default-model` once through dsh's
  own configuration editor, and dsh owns it afterwards (ADR-0151). Pi's row also names the current
  default model, because its CLI refuses `--provider pshermes` for a provider row that declares no
  model (amendment in ADR-0147, measured against Pi 1.6.1). Nothing else is written per
  model, so a registry edit changes native bytes only when the provider declaration or a
  default changes.
- **Addresses are stable.** The Local Provider binds the port declared in
  `providers.pshermes.baseUrl`, so a native row never points at a dead port after a provider
  restart (`34cd165`, `packages/pshermes/test/port.test.js`).
- **Authentication lives in one process.** SIWC access tokens exist only inside the Local
  Provider. `installDshManagedKeys` remains, because dsh's resolution chain cannot see
  `generated/dsh.env` and the registry schema requires an `apiKeyEnv` reference.
- **Apply is publish-then-restart.** The engine prepares, publishes, restarts the Hermes
  backend and swaps the snapshot; there is no staged slice, generation, hold or verification
  child. Exclusion is on the write side alone: apply and Setup refuse while a managed runtime
  is serving a turn.
- **Readiness is one axis.** `uninitialized` / `validation` / `active` / `stale`, decided from
  whether the managed files hold the published bytes. Drift is reported, not enforced.
- **Changed files are dsh's.** [ADR-0148](adr/0148-changed-files-are-dshs.md) deleted pshermes'
  own Pi change pipeline (evidence, extension, service, store and the isolated-realm bridge) and
  left the stock `dsh-workspace-changes` on its normal seat. A Pi session outside a git work tree
  therefore lists no changed files, as Hermes and dsh sessions already did.

Verified on real binaries after the retirement: `packages/pshermes/probes/pi-zero-models.mjs`
drives a turn through real Pi 1.6.1 and `packages/pshermes/probes/hermes-zero-models.mjs`
starts real Hermes on the loopback-only projection. With the four native binaries
(`PSHERMES_DSH_ENTRY`, `PSHERMES_PI_CLI`, `PSHERMES_HERMES_SOURCE`, `PSHERMES_HERMES_PYTHON`)
configured the adapter suite is 668 tests, 659 passing, no failures and 9 skips, and
`packages/pshermes` is 51/51. The enabled run also exposed a real defect: Pi refuses to start
on a provider row that declares no model, so its native row now names the harness default
(amendment in ADR-0147).

The three layers are now exercised together rather than only against fakes:
`probes/pi-loopback-inference.mjs` runs real Pi from the published `models.json` through the
real Local Provider to a fixture upstream, and `probes/pi-host-composition.mjs` boots a
disposable dsh web profile, trades its printed token for the owner cookie, creates a
Pi-owned conversation through the adapter's own route and prompts it. That composition found
a second defect: a conversation started from a model declared on an upstream provider was
routed to that provider, so Pi was launched with `--provider <upstream>` and refused it
(`34a98c4`). A headless profile cannot host the adapter at all — its plugin requires the
`connection` service, which only the web app provides — so this is the one path that
verifies the layer, and it needs no browser.

Two whole coverage lanes were retired once that environment was finally available, because
both described mechanisms ADR-0147 removed. The three-harness browser composition required
Pi, Hermes and dsh to reach ChatGPT themselves. The `PSHERMES_CODEX_CONTRACT=1` lane (six
files, 851 test lines and the fixtures behind them) measured 14 passing and 47 failing: the
failures asserted central-auth-before-dispatch, managed routes and a pinned
`@deepseek-ai/dsh-llm-pi-ai` version, and the rest leaned on the older `ctx.waterfall` plugin
API. What those lanes claimed to protect now lives in `packages/pshermes` (central auth, SIWC
and publication, 51 tests) and in the real-binary probes, so neither lane can go unrun again.

### Superseded by ADR-0147

The sections below describe mechanisms that no longer exist and are kept as measurement
history: the dsh live apply through the Host settings seam (2026-11-19), the activation
generation and pending-hold semantics quoted in it, the per-model distribution those holds
protected, and the Pi change-evidence pipeline the October verification reports measured
(ADR-0148). Read them as what was true at their date, not as current behaviour.

## Local provider and retirement of dashboard model editing (2026-11-22)

The opt-in [local provider](../packages/pshermes/README.md) reads each connection's upstream catalog. The dsh picker can select a newly listed chat model in the same conversation without editing the registry, running Apply or restarting the Host. See [what was verified](research/local-provider-model-discovery.md).

The dsh dashboard no longer edits providers, secrets, models or defaults, imports model candidates, or returns raw YAML. Edit `models.yml` and the adjacent `.env` locally for harnesses still using the registry. Overview, sign-in/out, Setup publication and conditional Apply on Overview remain. Pi and Hermes still depend on the published native configuration; their stock pickers were migrated to the loopback catalog later (`8d55ee4`), so what they publish now is one provider row and a default. The dated sections below describe earlier delivery checkpoints.

## dsh live apply through the Host settings seam (2026-11-19)

Apply no longer needs a Host restart for the ordinary dsh change. dsh's `llm-pi-ai`
providers and its `agent-default-model` default are volatile rows, so the registry-managed
part of each namespace is written through the Host's own settings service
(`ctx.get('settings').replace`) instead of the profile bytes. Registry-managed is the
whole claim: the replace carries the managed providers, so a provider the owner hand-added
to the profile, or an unmanaged field inside a managed provider, is not preserved by it —
those survive only on the raw paths. dsh re-registers the models from the resulting
`loader/volatile-update` and serializes its own profile, so pshermes never double-writes
and the published-identity fingerprint stays intact. This shrinks the dsh exception
[ADR-0145](adr/0145-dsh-web-only-startup.md) states: a restart is now the exception, not
the rule. Design:
[dsh live apply](superpowers/specs/2026-11-19-pshermes-dsh-live-apply.md).

Three consequences made the live path real rather than cosmetic. The dsh model list is
no longer frozen at mount: `chatgptModelsForDsh` is built inside each snapshot slice, so
the admission gate reads `snapshot.activeFor('dsh').chatgptModelsForDsh` per stream and a
model the apply just added is admitted as soon as the dsh hold clears. That is a promise
about a gate that exists: the gate itself is installed at boot, and only when the install
already had a managed dsh model. An API-key-only install installs none, so the seam
declines the live path for the *first* ChatGPT model added there — the plan falls back to
raw publication and Runtimes reports `pending-host-restart`, because a restart is what
installs the missing gate. No session hook is fabricated mid-apply.
Admission shares the apply's lease, so a dsh stream that arrives while an apply is in
flight is refused instead of answering from the slice being replaced — the stale-key
window and the refused-new-model window are the same window, and it is closed. The hold
and the slice move together: a live-applied dsh clears its hold only beside
`snapshot.activate('dsh')`, so no instant exists where the old slice answers unheld.
Readiness compares the dsh target semantically when the bytes differ — both sides parsed,
both well-formed, same tags and values, key order and quoting free — so a profile dsh
serialized itself is Active, while a truncated or malformed file still classifies as
drift, and only a real difference is stale. A tag is meaning: a literal that became a
same-text `!!js` expression is drift, because `toJS()` would erase exactly that difference.
The seam is revision-checked and verified. Both namespaces' revisions are read before
either write and passed as the expected revision, so a native edit between the two
replaces is detected instead of silently overwritten; a plan aimed at a profile other
than the running one is refused before any write, with the same copy Setup uses. A
resolved replace is not adoption, so the seam reads dsh's own registry back —
`listProviders` and `listModels` must serve the plan's providers and models, because
dsh's adapter catches a route conflict, logs it, and keeps the previous registration.
The failure semantics are the hold's, not the write's: a concurrent-edit conflict
(`SETTINGS_CONFLICT`) is refused before the remaining raw publication, and any other live
write failure reports `failed` and keeps the hold rather than promising that a restart
would adopt something. The two replaces are sequential, so a conflict on the second
leaves the first landed: the answer carries `committed`, the dashboard shows the partial
save rather than a plain refusal, and the refusal stops the rest of the apply — it does
not undo a write already made. A fallback publication stages its next-restart marker,
and a second apply while that marker stands stays on the raw semantics and keeps it:
a live write would clear the restart the owner is still waiting on. Runtimes shows the
difference, because only `pending-host-restart` now means the raw fallback.

What remains, stated plainly: the first Setup publication still adopts at the next Host
restart for the files it writes; the dsh profile is no longer among them, so a Host restart adopts
only the Pi and Hermes reads (ADR-0151). The
same raw fallback is taken when a plan carries a row-level difference, when the Host has
no settings service (it resolves only on a profile-backed boot), when the plan
projects only one of the two namespaces — the ordinary live path requires both — when a
fallback publication is still unadopted, and for a first ChatGPT model on an install that
booted with no managed dsh model. Files are
a separate matter from adoption: the live path publishes every other write at once,
`generated/dsh.env` included, and skips only the dsh profile file, which dsh serializes
itself; the new bytes reach dsh's credential answers only when three things hold together —
the projection-reading override was installed at boot, which needs an Active mount *and*
something for it to answer from (a managed dsh model or a projected key); a mount with
neither installs no override even when Active, and a stale one mounts its admission gate
without the projection, so in both the bytes resolve nothing until the restart — the apply
cleared that generation's dsh hold, and the apply activated the slice. Publication alone
never resolves anything. Verified by test only: the suite is green at 1206 tests / 1047
pass / 0 fail / 159 skipped, and no live-browser confirmation of the flow has been run for
this slice.

## dsh-web-only startup (2026-11-18)

The pshermes CLI is deleted; `dsh web` is the sole start path and the dashboard is
the sole configuration and sign-in surface. The plugin classifies the install before
mounting (Active / Uninitialized / Stale / Validation defect, [ADR-0145](adr/0145-dsh-web-only-startup.md)):
a fresh install mounts uninitialized with only the dashboard, its Setup tab carries
sign-in and first-run publication (`POST /api/pshermes/dashboard/setup/publish`, exclusive with the apply
engine), and the operator restarts the Host to adopt the published generation. Native
drift no longer kills the Host at mount: a stale mount holds admissions via a persisted
`startup-drift` hold and keeps the dashboard for repair. A directly started dsh
resolves managed API keys through a `credentials.resolve` override that answers from
the active generation's projection, so the removed launcher's env injection has no
equivalent gap; a value stored natively in dsh after mount still outranks it.

Implementation state: Tasks 1-6 of
[the dsh-web-only plan](superpowers/plans/2026-11-18-dsh-web-only-startup.md) are
committed and suite-green (1169 tests / 1010 pass / 0 fail / 159 skipped); docs
(ADR-0145, README×2, central-authentication, central-model-configuration,
install, STATUS) landed with a four-round fact-check. Task 7's disposable-profile
browser acceptance ran on 2026-11-18 against a temp `DSH_HOME` and API-key-only
registry — the uninitialized/stale/post-restart-active state machine,
`setup/publish` outcomes, and the apply route all behaved as designed
([verification record](verification/2026-11-18-dsh-web-only-startup.md)); real
ChatGPT OAuth sign-in remains untested on a live Host (suite pins only). Not done:
a deploy decision for the owner's installed profile — nothing in this slice is
deployed to the installed Host, which still runs the pre-CLI-abolition build from
`feat/webui-dashboard` HEAD before this slice.

## Configuration management in the pshermes dashboard (historical, 2026-11-17)

The sidebar now has a `pshermes` entry and a matching keyed main panel with Overview,
Providers, Models and Runtimes tabs. It edits the canonical configuration rather than
keeping a second registry: provider addition and write-only credential entry, model
add/update/remove, per-harness defaults and repair of a registry that becomes invalid
while the Host is running. Online SIWC login/logout uses the central auth store. Each
conversation is pinned to the account that was current when it was established, and a
pinned conversation refuses a different account before any credential work. A genuinely
new conversation adopts whatever account is current at the time, so a Host started under
one account can serve another after a dashboard login without a Host restart. Two
account boundaries remain: the Hermes check pins the turn rather than the credential
mint, because Hermes' `key_cmd` is global. The stock model picker is unchanged.

Subsequent fixes landed after this section was first written. Dashboard sign-ins no
longer mint a new OAuth client per request: the login passes the active registration
(or the only record after logout), a same-client same-subject re-login keeps the
registration and its pinned conversations usable, and a same-client different-subject
login is refused with 409 `Sign in with the same account as the selected registration.`
before anything is written. The real SIWC provider's deliberate identity-mismatch
refusal now reaches that 409 instead of collapsing into a 500. The login performs a
fresh status read immediately before the transaction: a concurrent logout or committed
change between the choice gate and that read is refused with the authenticated-change
409, and a pending registration left by a failed concurrent sign-in is reused instead
of duplicating. Two exact review scenarios are pinned by tests (a logout landing between
the reads; a multi-record state reached between the reads, which requires an explicit
choice). A stale auto-selection can no longer open the browser for an account the user
never chose.

The original dashboard used exact dsh Fetch routes for editing. Those routes, including `GET /registry`, have since been removed. Owned responses still use `no-store`; unknown routes get the transport’s 404.

Pending model and credential changes raise admission holds, and every path that causes
native inference — composer submission, compaction, slash commands, model and reasoning
changes — is refused while a hold applies. Inspection is not: settings reads, the command
catalog and discard recovery stay usable. External edits to the files do not themselves create dashboard holds.

Explicit apply takes a work lease for its whole duration, so a turn admitted after the
idle sample cannot have its runtime restarted underneath it; the lease is released on
every path, and a second apply is refused with a distinct message. Idle is not a
point-in-time peek: a runtime's persisted unknown-outcome marker counts as live work,
because a rejected adapter promise is not native completion. Idle inspection, including
warm command catalogs, neither waits for nor vetoes an apply, while discard recovery
waits through an apply and holds mutual exclusion so a restart cannot land mid-rebaseline.
Each runtime's outcome is reported independently: Hermes clears its hold after a verified
owned-backend restart, and Pi after a verified child spawn using the published generation.
A newer hold survives an older apply.

Two idle rules need their limits stated. A persisted unknown-outcome row inherited from a
previous Host does not block a global apply, because its native work is unreachable by
definition, while a row this Host created or spawned a child for does block it; if the
mapping tables cannot be read the apply is refused rather than guessed at. An externally
owned Hermes backend cannot be restarted by the adapter and keeps its hold. dsh models
stay Pending until the next Host restart because a plugin cannot restart the Host it runs
in, and that hold is cleared by the restart which publishes the staged configuration:
a marker recording the staged generation and a hash of the published bytes is verified at
startup before the hold is cleared, so a WebUI reload is not enough and an unrelated
output change can conservatively require another apply. dsh-native live apply is not
provided.

These boundaries remain. API-key-only dsh sessions are outside hold enforcement;
dsh holds are checked at each managed LLM stream admission, not at a universal dsh
session gate. Pi activation after an apply is a per-verification callback, not a
runtime-wide switch: the next `start()` that verifies a child activates the published
catalog for that runtime, so a Pi runtime with no usable existing view cannot be
bootstrapped from the dashboard alone and needs the operator to open a conversation
or restart. `Failed` in Runtimes is session-scoped to the latest apply
result; the persisted truth is the hold. Drift detection from ADR-0137 Q33/Q37 has
no implementation and remains out of scope. Remote-WebUI SIWC is also outside this
slice: login requires the browser and callback to reach the Host machine.

The slice was developed against `@deepseek-ai/dsh` **0.2.2-rc.3**, also the installed
version checked for this handoff. The keyed `main` slot, `sidebar.panellist`,
function-valued label and `{ size }` icon contract are pinned to that generation and
need rechecking on a dsh upgrade.

Verification is the package suites, not a live rollout: the adapter reports 1085 tests,
927 pass, 0 fail and 158 skipped; the session package reports 11 tests, all passing.
The mocked client and route tests passed. No browser acceptance ran: there is no
existing runnable disposable-profile dashboard setup with a fake auth store, and the
browser runner entry/session opt-ins are unset. Sidebar reachability, panel selection,
Overview rendering, provider Pending, apply clearing the hold and tab navigation in an
installed Host remain unverified. The live login round trip and a real provider add
are left to the owner on the live installation. The exact checks and gaps are in the
[verification record](verification/2026-11-17-dashboard-handoff.md).

## Hermes questions and approvals reach the WebUI (2026-11-16)

Hermes may ask the *client* a question and block until it is answered. pshermes' gateway
client handles only the requests it sent plus `event` notifications, and it never
advertised the capability, so Hermes classified the connection as one that cannot answer
and returned without sending a frame. A Hermes command that needed approval showed
nothing in the WebUI, and the `clarify` tool looked as if nobody had answered.

That bridge now exists. `GatewayClient` carries the other half of JSON-RPC
(`onServerRequest`, `respond`, `respondError`) and advertises
`client.capabilities {server_requests: true}` before any session is resumed.
`src/hermes-questions.js` maps the two native request shapes onto dsh's existing
question composer and back: `clarify` answers per `qid`, with a multi-select as the JSON
array string Hermes decodes and a skipped question as `null`; `approval` answers the
exact chosen word from the choices the queue proposed.

What is deliberately not translated: a cancelled approval writes no response frame.
Cancelling is a withdrawal, not a refusal, and a written `deny` would report a decision
the user never made. The command text is shown exactly as Hermes sent it, already redacted
server-side; pshermes performs no redaction of its own and never re-derives `choices`,
which `allow_session` and `smart_denied` trim upstream.

Two native contracts the first pass got wrong, found in final review and corrected with
failing tests first:

- A cancelled `clarify` answers `{}`, not `{answers: null}`. Hermes keys cancellation on
  the *absence* of `answers`; a present key is merged and reported as `submitted`, which
  would tell the model the user answered when they cancelled.
- The approval intent is attached only when dsh can express the whole choice set. dsh
  requires an approval intent's action labels to equal the question's options exactly
  (`BAD_INTENT`), and it has no slot for Hermes' `session` grant, so the common
  `once/session/always/deny` card carries no intent and renders as the generic option
  list. Options are never dropped to fit the intent.

Cancellation is also recorded when a request arrives rather than when its ask starts, so a
request withdrawn while queued never opens a stale card, and connection loss, replacement
and disposal withdraw whatever is still on screen.

Declining an unsupported request is method-specific, because the blanket answer was unsafe:
a window-owned method (`preview`/`terminal`/`window`/`tour`) is declined with Hermes' own
`4404` so the Desktop window can still answer, while a credential prompt is left unanswered.
Hermes turns a unanimous decline into `{value: "<error json>"}`, and its secret and sudo
callbacks save any non-empty string as the credential, so answering at all would have
replaced a stored secret with an error message. Silence was chosen over the other
credential-safe shapes (including an empty `value`) because any response settles the shared
request at once and would cancel a prompt another Desktop window is showing.

Verified by test only: the package suite passes with no failures. No browser acceptance, no real
Hermes round trip and no paid inference were performed for this slice.

Known limit, stated plainly: an approval or question that is open across a reconnect is
not re-delivered. Hermes replays unanswered requests through `open_requests` on
`session.resume`/`session.events.since`, and pshermes ignores them, so such a card stays
invisible until it times out. This is strictly better than never seeing it, and it is not
complete.

Out of scope and unchanged: permission profiles, approval floors and sandbox enforcement;
`approval.received` acknowledgement and resolve-all; the one-string prompts (`sudo`,
`secret`, vault, MCP consent); `setup_beat`; and the window-owned `preview`/`terminal`/
`window`/`tour` bridges. Design and plan:
[design](superpowers/specs/2026-11-16-hermes-server-requests-design.md),
[plan](superpowers/plans/2026-11-16-hermes-server-requests.md).

## An ordinary install, verified (2026-11-12)

The packed tarballs install into an npm-installed dsh 0.2.2-rc.1 with no launcher and no
source checkout, and all three harnesses answer from the WebUI:

| Route | Model | Measured |
|---|---|---|
| dsh | `gpt-6.1-sol` | 4.4 s |
| Pi | `gpt-6-luna` | 4.4 s, `Pi RPC` |
| Hermes | `gpt-6-sol` | 9.5 s, `Hermes` |

One requirement is documented in [install](install.md): start dsh inside the workspace the
seat lives in. The Hermes route is an ordinary `key_cmd` provider row in your own Hermes
config — no provider plugin, no second home, no provisioning step.
The Hermes gateway now falls back to `hermes` on PATH when the packaged path is absent,
and a persisted session whose working directory moved says which session to remove.

## Guard removal: one startup lock (2026-11-11)

pshermes now does three things and states them plainly: use dsh, Pi and Hermes from the
dsh WebUI; hand each harness the managed ChatGPT credential; choose the harness by model.
[ADR-0140](adr/0140-one-startup-lock-instead-of-an-ownership-ledger.md) replaces the
ownership ledger, the request ledger, the abandonment audit and the recovery commands with
one startup lock, and supersedes ADR-0138 and ADR-0139.

What a user notices:

- Admission before a prompt writes nothing and resolves one credential. Measured on the
  live preview: 5,428 ms to 216-374 ms from Enter to session acceptance (PR #23), and the
  remaining per-prompt store read is gone with the ledger.
- A crash, an aborted sign-in or a reboot no longer leaves an installation that needs a
  repair command. The next start takes the lock.
- The plugin applies to an ordinary dsh with no launcher and no ownership store; the
  package is installable as a tarball ([install](install.md)).
- The credential store keeps its lock, atomic rename and owner-only file mode; ACL
  verification and its PowerShell helper are removed.

What is no longer guaranteed:

- pshermes does not track whether a managed request completed remotely. The harness
  reports its outcome; the operator decides whether to resend.
- There is no audit trail of prior owners.

Test suite: **542 tests**, 434 pass, 88 skipped, 20 failures in this environment. All 20
are environment gaps, verified by running the same tests against the pre-change tree: the
change-capture suite pins Pi 1.4.0 while this box has 1.5.2, one test pins an older dsh
composition snapshot, and the Hermes native-loop tests need a Hermes source tree that is
not installed here. With `PSHERMES_DSH_ENTRY`, `PSHERMES_PI_CLI` and
`PSHERMES_HERMES_PYTHON` set, 529 tests run instead of 471.

This checkpoint distinguishes source already on `main`, locally verified preview
changes, and work still to specify. Historical verification reports retain their
original test counts; they are not automatically the current acceptance status.

## PR #22 review corrections (2026-11-05)

The fresh independent review identified an original-Hermes-home default overwrite,
append-only consumer inspection exhaustion and unconsumed dsh error-response bodies.
All three have regression-first corrections and independent source-review clearance.
The complete pinned offline suite passes **504 tests, zero failures, ten browser
skips (514 total, exit 0)**. [Correction evidence and interrupted-run limits](verification/2026-11-05-pr22-review-corrections.md).
This supersedes the test counts below, not their native-version or rollout limits.

## Central authentication integration: earlier local verification (2026-11-04)

Central `auth: chatgpt` now connects the real adapter to Pi, dsh and a dedicated
Hermes home. Generated-configuration composition passed with native Hermes serve,
Pi RPC, two concurrent dsh Controller sessions, one renewal, exact persisted
rotation, logout refusal and verified shutdown/released ownership. Account CLI
usage and recovery restrictions are in [managed authentication](central-authentication.md).
Independent product-source re-review found no remaining code issues. The complete
version-pinned aggregate now passes: **497 passed, zero failed, 10 browser skips**
(507 total, exit 0). No native authentication contract is skipped.

[Final evidence and qualification limits](verification/2026-11-04-central-auth-integration.md).
Verification uses isolated dsh 0.2.1-rc.5 and Pi 1.4.0. A reproduced Python WMI
fallback defect was corrected in fixture setup with RED/GREEN coverage preserving
the native child-process prohibition. The two earlier interrupted-run failures
pass in both complete aggregates; their missing historical assertion stacks are
not retroactively explained by the separate WMI fix.

This is local integration acceptance, not rollout approval. Browser acceptance,
real login, POSIX and native rc.1/Pi 1.5 compatibility are not claimed. No owner
deployment or native-installation modification was performed by this work.

## Native consumer lifecycle: earlier local checkpoint (2026-11-02)

Guarded Pi startup now gates native entry on consumer enrollment. Guarded Hermes
registers its launcher and authenticated server OS identities; Windows ancestry
and expected-identity checks refuse replacement processes. Shutdown seals new
starts, awaits registered children and requires a separate durable completion
acknowledgement before launcher release. Busy or uncertain cleanup retains
ownership, even when the Host catches the failure and exits zero.

Fresh full regression: **395/476 passed, 81 skipped, zero failures**.
[Evidence and qualification limits](verification/2026-11-02-native-consumer-lifecycle.md).
At that earlier checkpoint the Hermes lifecycle proof used synthetic retirement
responses and real isolated Python processes, not the installed Gateway lifecycle.
The integration checkpoint above supersedes its unfinished per-request authentication,
account CLI and final-review status. The running owner environment remains unchanged.

## Guarded startup wiring: earlier local checkpoint (2026-11-02)

Startup now acquires ownership before preparation/publication, and a Node preload
hands it to the child before native entry. Adapter initialization refuses a
missing claim; a stopped-operation wrapper shares repair exclusion. Fresh
regression: **385/466 passed, 81 skipped, zero failures**, with 9 new tests.
[Evidence and limits](verification/2026-11-02-guarded-startup.md).
At that checkpoint ownership was retained after every launch. The newer lifecycle
work above permits release only after verified shutdown, without making the
integration rollout-ready. No live installation was activated; full native-profile
readiness, auth CLI/UI and per-request central OAuth integration remain unqualified.

## Host ownership foundation: earlier local checkpoint (2026-11-02)

A private ownership boundary now serializes startup/repair, binds the actual Host
and consumers to OS boot/process-start identity, and refuses stale, orphaned or
uncertain ownership. Eight new tests include actual separate Node processes;
fresh default regression is **376/457 passed, 81 skipped, zero failures**.
[Evidence and limits](verification/2026-11-02-host-ownership.md).
Startup handoff and registered-consumer cleanup now have the bounded evidence
above. Legacy cutover, full native-worker integration and per-request admission
remain unfinished. The running owner
Host has not acquired this new protection.

## Central OAuth core: local implementation (2026-11-02)

The central authentication Module now implements verified SIWC login, saved
registrations, protected cross-process storage, serialized renewal and logout.
Fresh regression: **368/449 passed, 81 skipped, zero failures**, including 34
new core tests. Independent-review defects received a regression-first
correction pass. See [core delivery and limits](verification/2026-11-02-central-auth-core.md).
This is local source, not a live login or deployed capability. Host lifetime
exclusion, auth CLI/UI and actual Pi/dsh/Hermes product integration remain
separate work; the running owner environment was not changed.

## Central model/provider configuration: Phase 1 preview (PR #19)

The startup-only [Central Model Registry workflow](central-model-configuration.md)
implements ADR-0137 preflight, adjacent canonical `.env` references, native
Pi/Hermes/dsh projections and existing `modelRoutes` integration. Migration is
explicit and requires stopped runtimes; invalid central configuration never
falls back to old native settings. Unmanaged native configuration is preserved,
and centrally managed dsh session selections no longer save the native default.

The full package test run passes **330/340**, zero failures and ten opt-in
browser skips. Installed Pi/dsh schema checks, check-only CLI success, real Pi
RPC startup without inference, Cordis default-service isolation and Hermes'
native provider normalizer pass. Failure cases verify refusal before publication
or Host launch. See [verification evidence and limits](verification/central-model-phase1.md).

Independent Standards/Spec review found three source defects, now corrected:
empty Pi reasoning maps fail preflight; excluded managed credential references
are removed from the Host's inherited environment; model withdrawal with unowned
fields refuses before publication with explicit migration guidance. These review
fixes are source-only, not installed in the running preview. Their failing tests
now pass, including removal/exclusion and repair in Pi/Hermes/dsh; the revised
diff has not yet had a second independent review.

An authorized, unmerged PR #19 preview is installed in `pshermes-poc` from
immutable adapter release `c5cd9e6`. The River migration now uses one canonical
`river` provider and the owner-selected existing dsh credential across all three
native projections. DeepSeek routes to dsh and GLM routes to Pi independently of
that shared provider. Authenticated catalog checks and the rendered pshermes
picker show one River group without legacy provider aliases; fresh dsh/Pi
sessions work and native Pi reports `river` / GLM / Off / ready without inference.
The explicit **Pi** mode now uses Pi distribution eligibility rather than the
global routing preference: selecting River DeepSeek creates a fresh Pi-owned
conversation and reaches `river` / DeepSeek / Off / ready. The real-browser check
confirms the mode stays Pi, while pshermes mode still uses DeepSeek → dsh.
Existing history prefixes and the standalone Pi configuration were preserved;
old sessions pinned to removed provider aliases are not silently rebound.

This preview is not generation-correlated Configuration Activation. **Phase 2**
generation/state, live admission/drift, restart/recovery management and **Phase 3**
WebUI dashboard/editing remain unimplemented. Use the documented stopped-runtime
workflow rather than editing or rotating central settings during managed work.

## Earlier installed checkpoint: Pi Stop follow-up

PR #14 is merged as `f7b0fc1`; `pshermes-poc` now points at frozen release
`main-f7b0fc1`, including the runtime cancellation repair and the command Stop
control. Earlier rollout and delivery sections below are historical checkpoints.

The initial real-browser check found a locked, nonempty command draft with
disabled Send rather than Stop. The deployed client correction now offers command
Stop through the existing session-scoped cancellation service. The isolated
real-browser regression passes **1/1**, including direct click without reload,
unknown-outcome presentation, explicit discard and a follow-up command without
inference. The related suite passes **291/301** with zero failures and ten
opt-in browser skips; the new browser test passes separately. Live rollout
verified all 45 packaged files, authenticated routes and delivery of the Stop
code to the browser, with no activation failures. Existing owner conversations
were not used for command/Stop testing.
[Evidence and limits](verification/2026-10-30-pi-command-stop-browser.md#live-rollout-after-pr-14)

## Pi file-change presentation: remaining acceptance (#9)

The production observer, metadata mapping, retained provider and file-change
presentation are merged and included in `main-f7b0fc1`; the early "not
implemented" checkpoints below are historical. The approved workspace-only
1 MiB-per-side / 8 MiB-per-turn capture policy remains unchanged. PR #12 removed
the separate native RPC record cap and budgets optional evidence against full
encoded history, resolving the old aggregate-RPC blocker/TODO. See the
[failure-matrix follow-up](verification/2026-10-26-pi-change-failure-matrix.md).

Offline disposable-browser verification reproduced a cold-restoration defect:
converted `tool/call` arguments differed from the assistant's advertisement.
The local projection fix now aligns both the advertisement and saved stream with
final arguments. The installed SDK regression is red before the fix and green
after it. A **fresh six-case matrix passes initial/reload 1/1 and cold-Host
replay/reload 1/1**, with no resend and unchanged native transcripts. Partial
errors and excluded/no-op evidence retain their distinctions. The default suite
passes **291/302**, zero failures and eleven opt-in skips; browser passes ran
separately. The fix/fixtures/report remain **uncommitted and undeployed**; the
original invalid display logs are preserved, not repaired or migrated.
[Reproduction, fix and boundaries](verification/2026-10-30-pi-change-browser-matrix.md)

Remaining gates:

- Review and publish the local argument-consistency fix and its regressions;
  fresh-capture replay does not establish recovery of existing invalid logs.
- A fresh native dsh turn's aggregate summary through the installed bridge,
  rather than only its historical per-tool cards.
- Custom-tool shadowing, permission/extension composition, hostile filesystem
  races and intervening-writer attribution beyond the isolated fixtures.
- Crash-safe evidence storage before event announcement, including the real
  event-sequence path and the normal installed persistence/read boundary.
- Final independent review and criterion-by-criterion evidence audit, preserving
  unsupported tools/paths, exclusions and skipped tests in the coverage report.

[#9](https://github.com/eitaar/pshermes/issues/9) remains open; no acceptance
checkbox is marked complete by this documentation checkpoint. The next bounded
step is review/publication of the locally verified consistency repair, not
another owner-profile deployment.

## Historical delivery boundary

- Last recorded `HEAD` and pushed invocation fix: `deef2c4`.
- Local uncommitted product changes: native `skill-invocation` context recording
  in both runtimes, sent-chat skill links, and their regression/browser coverage.
  These are installed in the verified local preview, not yet on `origin/main`.
- Latest recorded combined suite for that preview slice: **202 passed, 0 failed,
  1 skipped** (isolated Pi-question fixture), 203 total. That is an earlier run,
  not a test rerun for this documentation update. The isolated question fixture
  passed separately in its own earlier environment. Active LSP checks on the
  changed JavaScript files timed out; no LSP-clean claim is made.

## Local Pi permanent-deletion checkpoint (2026-10-29)

The existing deletion plugin now has a private local derivative coordinating Pi
native/display history, change evidence and mapping cleanup, with verified child
exit and persisted partial-failure retry. Dedicated tests pass **43/43**, and the
isolated existing-UI browser regression passes **1/1** after the final text change.
The command-output truncation notice is now fixed, with an additional boundary
regression. The fresh related suite passes **135/135**, and the broader adapter/
session/deletion-Host run passes **284/293**, with zero failures and nine opt-in
browser skips. Those counts describe the full local worktree, not the selective
rollout described below. Hermes deletion remains unsupported. See the
[verification and limits](verification/2026-10-29-pi-coordinated-deletion.md).
Earlier delivery counts below describe their historical slices, not this run.

### Live limited rollout (2026-10-29)

Deletion menu plus the command-output notice are now installed in `pshermes-poc` from an
immutable local release, with the adapter/session/router dependencies frozen to it. The
unchanged RPC record cap, prompt timeouts and file-change presentation stay at the prior
baseline. Fresh scoped tests pass 86/86 and 7/7; the updated Host serves authenticated
deletion routes (401 unauthenticated) with no activation failures, and the existing session
menu shows **Delete conversation** with Pi-specific wording. No conversation was deleted;
six broader tests that expect the excluded changes remain failing on the unchanged baseline.
[Evidence and recovery](verification/2026-10-29-pi-delete-live-rollout.md)

## Rollout revision (2026-10-29)

The deletion plugin is host-only now: its own Delete menu item, bulk button and Client
bundle are removed. dsh's **Archive session** is the sole trigger — ordinary conversations
archive exactly as before, while an archived managed Pi view is permanently removed
(Pi transcript, retained change evidence and pshermes mapping; project files kept).

The profile patch layer also gained explicit `modelRoutes` (native default → dsh/river,
`zai-org/GLM-5.3-Flash` → pi/custom-river-ai), which fixes New session's 400. Verified:
both routes listed, native-default creation 201, session menu shows Archive only, archiving
a temporary Pi view removed it, plugin Host tests 25/25.

## Implemented and observed

| Capability | Current boundary and evidence |
| --- | --- |
| Model-driven and explicit runtime selection | pshermes plus manual Hermes, Pi and DeepSeek Harness entries; a model/runtime change creates a new conversation. [Model routing](verification/2026-10-23-model-driven-mode.md), [Pi preview](verification/2026-10-23-pi-webui.md) |
| Direct Hermes/Pi chat | Registered external-runtime Agent handles with the stock composer/Chat; native loops/history remain canonical. Text, reasoning, tool history, Stop, per-session effort and same-identity reopen have bounded evidence. [ADR-0136](adr/0136-register-external-runtime-agents-without-replacing-the-native-factory.md) |
| Unknown-outcome recovery | Both runtimes offer explicit discard, not resend/continue. Archive the observed prefix, close locally as aborted, verify native idle identity and re-baseline. Limits include advertised-only tools and latest-abandonment-only retention. [Discard evidence](verification/2026-10-23-unknown-outcome-discard.md) |
| Skills | Scoped local/runtime catalog and explicit `/name` instructions. Real invocation was repaired by `64f1e84` and `deef2c4`; registry counts alone did not prove it worked. [Skill corrections](verification/2026-10-24-skill-catalog-for-external-runtimes.md#invocation-corrections-after-the-original-catalog-delivery) |
| Skill inspection | Composer chips use dsh's existing file viewer. New sent-chat skill links also work in both runtimes after reload, via separate recorded invocation context; this part is preview-only/uncommitted. Old messages are not backfilled. [Preview evidence](verification/2026-10-24-skill-catalog-for-external-runtimes.md#clickable-skill-preview-correction) |
| Runtime commands | Native catalogs/dispatch, prefixed collision aliases, native textual output/errors and shared busy/Stop handling. Terminal-only Pi UI is not recreated. [Commands](verification/2026-10-24-skill-catalog-for-external-runtimes.md#runtime-commands) |
| Pi questions | Stock dsh question composer over the existing Pi response path. Radios, checkboxes, custom text and cancellation work; batch questions remain sequential, previews are plain option descriptions. [Question evidence](verification/2026-10-24-pi-native-question-ui.md) |

Native dsh remains on its own inference path. Reusing dsh's viewer or composer
means those particular UI components are shared, not that all runtimes expose
all native dsh capabilities.

## Resolved latency report

The owner tested the perceived delay before Pi responds and confirmed
**jev-skill-router filtering** as its cause, then declared it resolved. The
adapter's earlier cold/warm sample did not isolate router cost and must not be
presented as an alternative confirmed root cause. No latency optimization is
queued for the next stage. [Measurements and owner resolution](verification/2026-10-24-pi-latency-and-ui-parity.md)

## Historical UI gap investigation and implementation checkpoints

The read-only comparison in the owner's `testtttttt` workspace showed:

- Pi's projection retains mainly tool text/errors and drops result `details`;
  native diff/changed-file metadata is not connected to dsh's rich cards.
- Accurate per-tool and per-turn `+N -M` summaries and equivalent file-preview
  cards are absent for the observed Pi writes. The before-image was not retained.
- Explicit deliverables are distinct from changed files. Pi does not currently
  have the equivalent of the native dsh present-files path in that conversation.
- Explicit skill context now appears, but broader actual Pi system/extension
  input snapshots are not projected into Trajectory.
- Token/cache/throughput presentation is not connected.

The owner selected direct Pi `edit`/`write` change presentation as the next
slice, allowing a managed observation extension when needed. Changed-file cards
are included; explicit deliverable presentation, full Context/usage parity,
Hermes parity and guaranteed shell/nested-tool coverage are excluded. The
[design](superpowers/specs/2026-10-25-pi-file-change-presentation-design.md)
and [spec #9](https://github.com/eitaar/pshermes/issues/9) record that scope.
The owner approved workspace-confined capture and the 1 MiB-per-side /
8 MiB-per-turn caps by direct question on 2026-10-25; earlier claims that
`continue` approved them were incorrect. An [implementation
plan](superpowers/plans/2026-10-25-pi-file-change-presentation.md) is being
executed on `feat/pi-file-change-presentation`; it is not complete. Planning found a
[contract blocker](verification/2026-10-25-pi-change-presentation-contracts.md):
native dsh changed-file summaries are live-only, and its current public service
cannot accept external evidence. The owner rejected the proposed dsh source/API
change. An executed installed-SDK probe now confirms that the existing observer
can generate live summaries from real Pi-style projection when a Git baseline
finishes before mutation: one file, +1/-1, matching historical hunks. Early
mutations, ignored targets and non-Git workspaces remain uncovered, and observer
recreation loses the old summary. A fifth fixture scenario now composes an
isolated official observer with a plugin-owned provider, reloads retained fixture
JSON and serves it through unchanged stock summary/diff handlers. No native
service method is patched. This proves a plugin-only mechanism, not production
persistence, authentication, loader configuration or Host/browser restart.
The [real-Pi operation probe](verification/2026-10-25-pi-native-file-observation.md)
now also passes: direct create/overwrite/disjoint edit/no-op, native policy denial
and final input mutation, concurrent same-file calls, capture limits, applied
content on abort, and BOM/CRLF. Captured evidence and native edit details reach
RPC and Pi's real transcript. This uses an isolated scripted provider/extension,
not the owner's installed extension stack or deployed adapter. The latest package
mechanism-proof suite passed **180/186, 0 failures, 6 browser skips** with the
[combined route probe](verification/2026-10-25-pi-change-route-integration.md):
real Pi evidence backs stock summary/diff handlers; revert-to-original is zero,
and a fresh Node process replays the same scratch evidence despite a later
current-file edit. This is not production metadata mapping, storage, UI or a full
Host restart. Production path/race safety, custom-tool compatibility and
Loader/authenticated-browser integration remain; reduced per-tool-only scope
has not been approved.
The subsequent [installed wiring and browser evidence](verification/2026-10-25-pi-change-wiring.md)
now establishes one real Pi creation turn's native `Write` card, net `+1 -0`,
stock historical/current-file previews, page reload and replay after a separate
Host restart. The new read-only browser regressions pass **2/2** and confirm
existing native dsh edit/write cards still render. The latest package run passed
**213/222, zero failures, eight opt-in skips, one explicit TODO** (the two new
browser cases ran separately at the earlier checkpoint). The [production failure
matrix](verification/2026-10-26-pi-change-failure-matrix.md) now covers ordinary
failure/limit/overwrite/partial cases with real offline Pi and the installed
Session projection. It also confirms an unresolved aggregate-RPC overflow for
two individually bounded writes; the TODO is not passing acceptance. Browser
reverification, live native aggregate regression, crash-safe publication and
final review remain open.
The false idle-recovery gate was [traced and fixed](verification/2026-10-26-pi-idle-restore.md):
Plan Mode writes its untouched default state after settlement at shutdown. Only
that exact neutral state is normalized; meaningful state and genuine unknown
outcomes still block. The original view then reported `ready` with the same
native identity and unchanged canonical messages. No new send, discard or manual
rebaseline was performed; new-turn sending remains unverified.
Historical changes with missing evidence remain unknown, not reconstructed from
today's workspace.

## Tracker and unfinished acceptance

- [#2](https://github.com/eitaar/pshermes/issues/2): umbrella routing/spec.
- [#3](https://github.com/eitaar/pshermes/issues/3): plugin/selector. Its original
  Pi-deferred note is historical; Pi is now available. Keep remaining acceptance
  auditing separate from this status checkpoint.
- [#4](https://github.com/eitaar/pshermes/issues/4): Hermes path; the gated
  single-use WebSocket ticket and real owned-backend restart/backoff checks
  remain gaps in the recorded connection matrix.
- [#7](https://github.com/eitaar/pshermes/issues/7): direct Pi chat. Implemented
  independently of the still-unimplemented delegation task #5; full teardown,
  unsupported/unavailable matrix and acceptance audit remain separate gates.
- [#9](https://github.com/eitaar/pshermes/issues/9): Pi file-change presentation,
  child of #7. Implementation is merged/deployed; the remaining acceptance
  matrix is listed above. A saved creation turn has browser/reload/restart
  proof, not full-feature acceptance.
- [#8](https://github.com/eitaar/pshermes/issues/8): discard-only recovery, with
  the narrower remaining limits above; not an instruction to implement resend.
- [#5](https://github.com/eitaar/pshermes/issues/5) and
  [#6](https://github.com/eitaar/pshermes/issues/6): Hermes delegation to Pi/dsh
  remains unimplemented and deferred in the owner's current work order.

No milestone completion, central approval enforcement, full native UI parity,
or general remote-runtime compatibility is claimed by this checkpoint.

## First-publication live apply and never-prompted model confirm (2026-11-19)

Slice spec: docs/superpowers/specs/2026-11-19-first-publication-live-apply.md (4719338). Issue #95 (first-Setup restart) and issue #96 (never-prompted model-confirm 503).

- Setup publishes the prepared files and stages a `dshActivation` marker; the operator restarts the Host. The experimental, test-only first-publication live hook was removed. Ordinary Runtimes Apply still uses the live settings seam where supported.
- #96: a never-prompted Hermes session (zero messages) whose `config.set` was acknowledged now confirms the switch when the live row names the captured pre-switch model (`previousModel`, nonempty-string snapshot taken before the await); absent rows, third-model rows, and unestablished previous models still refuse. The route/503 body's `reason` now surfaces in the client (336a35b + 9012691 + 8b6d3ee).
- The first-publication tests cover the restart marker, hold ownership and failure recovery. Never-prompted model confirmation is separate.
