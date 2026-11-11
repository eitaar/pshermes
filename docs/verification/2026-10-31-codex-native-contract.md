# Codex native contract gate — BLOCKED

Date: 2026-10-31. Worktree `pshermes-codex-contracts`, branch
`test/codex-native-contracts`, base `a4e4823` plus approved planning docs
`af49582`. Owner authorized Native inline execution; real authentication,
inference, deployment and architecture changes remain separately gated.

**Gate 1 is not satisfied. Do not execute Tasks 2–4 or claim OAuth delivery.**
This report freezes observed candidate interfaces, not production adapters.

**Remaining gates, rechecked 2026-11-02:** see the
[release-gate assessment](../research/2026-11-02-siwc-release-gates.md).
Official saved-registration/account controls and verified returning identity
remain unresolved; Pi1.4/1.5 share the inspected auth module's limitations.
Managed-Host lifetime exclusion/legacy cutover is not established by a refresh
lock, `--stopped` or Hermes discovery. Product storage/deadlines, connected-app/
privacy/background-consent qualification, Pi1.5 compatibility and explicit live
provider approval remain independent. No new architecture is approved here.

## Official SIWC candidate — offline wire/continuation slice passes

The owner approved design/dummy verification of the documented OSS SIWC flow;
see the [design amendment](../superpowers/specs/2026-10-31-central-codex-auth-design.md#approved-supported-flow-amendment--2026-11-01),
[primary research](../research/2026-11-01-chatgpt-plan-supported-flow.md) and
[native compatibility plan](../superpowers/plans/2026-11-01-siwc-native-compatibility.md).
The older fixed-Codex-client/backend-api measurements below remain route-specific
historical evidence, not SIWC or account-entitlement acceptance.

### Construction and native continuation

Opt-in `test/siwc-native-contract.test.js` now passes **17/17, zero skips** after the review corrections below.
The initial stock construction gate was **2/3**, with Hermes correctly failing
for `max_output_tokens` and flat function tools. That stock limitation remains
a separate characterization test; it has not been reclassified as compatible.

- **Pi:** installed 1.4.0 `openai` provider uses public Responses and native SIWC
  filtering. `ModelRuntime.completeSimple` constructs a compliant request even
  when maxTokens/temperature/long cache are requested. A real `AgentSession`
  then executes the local tool and continues without a replacement agent loop.
- **dsh:** installed native llm-pi-ai + `ctx.llm.stream` constructs the same
  checked representation. A real native `AgentLoop` executes the tool and
  continues; this is **not** SessionController/composer admission evidence.
- **Hermes:** unchanged d923a5e loads a fixture external model-provider plugin
  through existing `ProviderProfile.create_client`. Its small client adapter
  removes unsupported token/temperature/cache controls and moves function/custom
  declarations into developer `additional_tools` input. Native kwargs remain
  unmodified; Hermes' `extra_body` bulk SDK-transform bypass is preserved.
  `AIAgent.run_conversation` builds, sends, executes the tool and continues.
  This qualifies that external extension path, **not stock Hermes compatibility
  or an installed/production plugin**. No native source patch or inference
  proxy is used. Final HTTP capture never rewrites the outgoing request.

Each loop first completes a synthetic prior exchange, then admits a second
input which calls `fixture_tick` once and finishes after its result. All three
HTTP requests assert exact public endpoint/bearer, `gpt-6.1-sol`/High,
`store:false`/`stream:true`, omitted forbidden fields and supported local-tool
declarations. Both second-turn requests retain ordered prior user/assistant/
current-user context; the continuation also retains the matching function call
and tool output. Construction-only cases still return synthetic HTTP 400;
loop cases instead supply synthetic SSE. Neither contacts a real provider.

### Terminal-response handling

Nine negative cases exercise `response.failed` (synthetic plan usage limit),
`response.incomplete` and EOF after an output item but before a terminal event.
All must report a non-successful native turn and execute no tool. Partial text
may remain in native history; the assertion is about completion, not erasing
canonical output.

A regression exposed Hermes' native assembler treating EOF with usable output
as status `completed`. The external Provider's raw-stream wrapper now refuses
EOF without a terminal frame; native failed/incomplete handling remains intact.
This is separately observed RED→GREEN evidence, not a rewritten terminal SSE.
Hermes retains its own retry policy: the synthetic truncated case makes three
failed attempts before returning failure. This is not an OAuth renewal-refusal
or no-replay proof, and it does not change the approved session/input boundary.

### Independent review corrections — 2026-11-02

The independent review of `b47c1ad..f92c438` blocked acceptance on two P1
oracle gaps, not demonstrated product defects. Both were corrected in one
parent-led RED→GREEN pass; no second independent review was performed.

1. An observation-only runner wrapper now takes deep snapshots immediately
   before both external Provider entry methods (`create`/`stream`) and after
   invocation, without replacing shaping or HTTP behavior. Returned native
   snapshots are separate from final HTTP records. Assertions resolve native
   `extra_body` precedence and compare the entire wire body: only the three
   documented control omissions, supported tool relocation and SDK stream flag
   differ; input/tool content and other controls must match exactly. Both
   returned snapshots and the full original kwargs must remain unchanged.
2. A shared request oracle now checks every successful, failed, incomplete and
   truncated outgoing request, including Hermes retries and seeded context.
   A real Pi truncated result is corrupted in memory one field at a time:
   foreign URL, wrong bearer, model, effort and missing input must each fail the
   same negative-case oracle. The old four assertions accepted all five
   corruptions; that reproduction is retained as historical evidence.

`review-fixes-red.log` records both expected failures; corrected construction/
loop/mutation cases pass in `review-fixes-first.log`. Final results are below.
The original independent review remains in `final-review.md`; fixes are verified
by the parent-run tests rather than an implied reviewer reapproval.

### Verification and remaining gates

- Selected SIWC + historical admission/actual-Adapter tests:
  **22/22 pass, zero skips** (17 SIWC, 3 admission, 2 actual Adapter).
- Default full project suite with installed paths and OAuth opt-in disabled:
  **334 pass / 389 total, 55 skips, zero failures**.
- Seven changed-path LSP probes were inconclusive, not confirmed clean.
  Repository-Python missing-import findings for the external provider are
  environment false positives: the explicitly configured Hermes interpreter/
  source executes those imports in all enabled Hermes probes. Correction-path
  probes remain non-certifying (one inconclusive, plus three Semgrep false
  positives for literal runpy fixture flags). No blanket LSP-clean claim.
- Evidence: `.superpowers/sdd/2026-11-01-siwc-native-compatibility/`, including
  `adapter-green.log`, `loop-first.log`, `loop-green.log`, `stream-first.log`,
  `truncated-green.log`, initial `enabled-final.log`/`default-final.log`, and
  corrected `review-enabled-green.log`/`review-default-green.log`.

That wire/continuation slice alone does **not** establish controller admission;
see the subsequent dsh checkpoint below. SIWC Hermes/Pi Adapter warm-renewal/
reconnect adoption, durable cross-process publication, production
plugin registration/setup-failure admission, auxiliary cache adoption, model
entitlement/catalog shape or truthful subscription readback. Existing backend-api
Adapter successes do not automatically transfer to SIWC.

Installed Pi AI already contains `auth/oauth/openai-chatgpt.js`, but its
exchange checks ID-token presence rather than signature/issuer/audience/nonce,
returns neither ID token nor verified identity, and starts dynamic registration
on every login. Secure OAuth/returning-registration integration remains open.

Stopped-Host absence remains independently unproven: current startup relies on
`--stopped` and Hermes discovery, not installation-wide dsh lifetime exclusion.
Production auth/store/CLI, real sign-in, terms/privacy/background-consent
qualification and rollout remain gated. Installed native sources and the
running owner configuration are unchanged.

## Native dsh controller admission — 2026-11-02

Five opt-in `test/dsh-controller-contract.test.js` cases pass against
installed dsh **0.2.1-rc.3**. They run real `TypertGatewayService.invoke` with
the installed SessionController's generated Host descriptors, actual
`SessionController.create/prompt`, native AgentLoop, JSONL persistence,
SessionQuery, default-model, filesystem, attachment and FileUploads services.
The fixture never calls `Agent.followup` directly.

Fixture-only per-instance controller wrappers perform central dummy admission
after native Gateway structural/access validation and before controller cold
activation or prompt mutation. The native controller's own content/time-zone
validation still executes on admitted requests. This uses the existing
`owned-creation.js` instance-wrapping pattern; actual Gateway calls prove it is
reached on rc.3, without prototype/source edits. The older rc.2 proxy observation
does not establish this rc.3 behavior.

### Observed boundaries

- Create a named native session and submit two inputs across one same-grant
  renewal. Dispose the entire native composition, reopen its real persisted
  JSONL history, and let the third controller prompt cold-resume the exact
  identity. A fourth held-response prompt provides the busy-renewal boundary.
  All four actual HTTP requests retain `openai/gpt-6.1-sol`/High, exact public
  endpoint, current central bearer, `store:false`/`stream:true`, no forbidden
  fields and exact prior/current user/assistant entries, including message
  content, order, IDs and status. Only the initial native-generated developer
  envelope is checked structurally, not against fixed runtime metadata text.
  Extra conversation/developer entries are rejected. Initial and resumed native
  request headers agree; headers are emitted on configuration/series boundaries,
  not necessarily once per prompt.
- Busy admission, failed live renewal, failed create, cancelled input, replaced
  live grant, failed cold renewal, replaced cold grant and replaced-grant create
  all refuse. Before/after comparisons include complete canonical-log hashes,
  inbox contents, live agent/session presence, native event and HTTP counts,
  hashes of every persisted history file and the admitted access epoch. Cold
  refusals leave both agent and session unpublished.
- Native bad wire input, invalid time zone, whitespace-only input and
  unauthorized Peer retain their expected native failure codes. Structural/
  access denials and busy/cancelled input do not enter central resolution.
- Native model-catalog reads with both fresh and renewal-due dummy access state
  cause zero central resolutions or refreshes. Native credential mutation is
  trapped. Nine independent corruptions of returned HTTP records are rejected
  by the same wire oracle: endpoint, bearer, model, effort, missing history,
  suffixed current-user/prior-assistant text, duplicate prior user and an extra
  developer entry.
- All three admission-guard disposals restore the exact original own-property
  descriptors (or delete originally absent overrides) while the native Controller
  is still alive. Cleanup compares raw own descriptors: Cordis returns fresh
  method proxies, so ordinary function-get identity is not a valid guard.

The initial no-controller mode failed 3/3. Native schema/injection setup then
exposed exact no-argument catalog, explicit Cordis `agents` injection and
`mode:'queue'` requirements; tests did not bypass those checks. Strengthening
native validation caught missing mode in the invalid-content/time-zone fixture;
those requests now pass schema validation and reach the intended business checks.

### Qualification, not production delivery

The carrier/command registration leaves and absent-Workspace registry are
fixture stubs; browser composer, physical HTTP/WebSocket authentication, command/
image/file tools and Workspace policies are **not** qualified. The busy fixture
conservatively rejects input while native work runs; it is not an adopted change
to production queue behavior. Admission/renewal authority and access distribution
remain in-memory fixture orchestration, not product code or a cross-process
store. This does not prove real OAuth, refresh-token rotation, concurrent-session
publication, current provider acceptance or Hermes/Pi SIWC renewal adoption.

Independent review of `84c814a` found one P1 history-oracle gap and one P2
standalone guard-disposal gap. Read-only parent reproductions confirmed both;
`controller-review-fixes-red.log` then fails the two new assertions before the
fix. One parent-led correction pass replaces substring/subsequence matching with
exact controlled entries and restores original descriptors through raw identity.
`controller-review-fixes-green.log` passes **5/5**. The original verdict remains
in `controller-review.md`; this is not an independent reapproval.

After corrections, selected controller/SIWC/historical admission/Adapter suites
pass **27/27** (5 + 17 + 3 + 2), zero skips; default full project suite passes
**334/394**, 60 skips, zero failures. Final evidence is
`controller-review-enabled-green.log` and `controller-review-default-green.log`
in the existing SIWC workspace. Earlier `controller-*.log` files retain the
historical red/green checkpoints. Active changed-path LSP probes do not certify
all-clean status when inconclusive.

Baseline `src/owned-creation.js` uses the same proxy-sensitive cleanup pattern;
it was not changed or independently qualified here. The fix and disposal proof
above are limited to the new dummy-auth fixture, not a production ownership fix.

## Cross-process SIWC publication — 2026-11-02

The opt-in `test/siwc-publication-contract.test.js` passes **21/21** after one
parent-led RED→GREEN correction of the independent review's P1 rotation oracle
gap. No second independent review was performed. This remains offline mechanism
evidence, not production OAuth/store delivery or Gate 1 clearance.

### Real process/filesystem boundaries

- Two different audited native dsh child PIDs create different AgentLoop session
  IDs. Each completes a first input, then a second input and genuine local tool
  continuation. Start/pre-input callbacks request private metadata from separate
  short-lived credential-helper processes. Catalog/credential reads only read
  the admitted access file; they never invoke the central helper or refresh.
- Helpers share one fake grant in a real protected file, under a real exclusive
  directory lock with an owner nonce and **no automatic stale takeover**.
  Both second-input admissions rendezvous before helpers start; first refresh
  stays paused until another helper actually reports filesystem-lock contention.
  The IPC barrier is scheduling, not the refresh exclusion mechanism.
- The authority rereads current generation/attempt under the lock, atomically
  publishes and file-syncs an attempt before synthetic refresh, then commits
  rotating access/refresh/expiry together under unchanged generation. Only one
  provider dispatch is recorded. Both native processes receive access epochs
  `[0,0,1]`; refresh PIDs are separate from native PIDs.
- Native snapshots contain only version/generation/access/epoch/expiry, while
  private receipts contain generation/epoch/expiry only. Receipts and local file
  schemas/epochs/adopted generation are checked **before input mutation**, not
  merely when a later LLM stream resolves credentials.
- Every captured HTTP bearer is compared independently against the persisted
  central authority, not the native file. All six successful HTTP requests keep
  the exact public endpoint, model/High, store false/stream true, restricted
  fields, complete controlled user/assistant history and tool-call/result replay.
  Tool declarations are exact; only native dynamic developer text is structurally
  checked. Ten independently corrupted records fail the same wire oracle.

### Review correction: persisted rotation tuple

The independent review of `221bbfb` found one P1 acceptance-oracle gap, not a
proven product credential defect. In a disposable source copy, retaining the old
refresh token still passed the original happy test 1/1; logs are
`publication-review-rotation-{original,mutant}.log`. Source copy/dependency
junction were removed; checkout/installed/owner sources stayed unchanged.

The private observer now compares the actual persisted access token, refresh
token, epoch and expiry against independent literal worked examples for the old,
rotated and replacement grants. It returns **only a comparison boolean**, never
tokens or the tuples. Shared assertions require the correct rotated tuple on
success, preserved old tuple on failed commits, and replacement tuple after
generation fences. Three deliberately bad persisted outcomes (old refresh,
old access, wrong expiry) still complete native turns but must fail that same
rotation oracle. `publication-review-tuples-red.log` fails all three before
correction; `publication-review-tuples-green.log` passes the three controls plus
normal success. The original review remains in `publication-review.md`; this is
not an independent reapproval.

### Refusal and recovery

- Four separate permission-check/write/fsync/rename injections during rotated
  central commit leave the old credential and persisted attempt. Both native
  inputs refuse before canonical history/inbox/status/HTTP mutation. A new
  helper process still refuses the attempt without another provider call.
- The same four native-file publication failures refuse both inputs even after
  central rotation succeeded. Old native file epochs remain `[0,0]`. An explicit
  metadata-only fresh helper can recover distribution without refreshing again;
  no native input is automatically replayed.
- Stale files and extra-key files deliberately substituted after publication are
  rejected at pre-input admission. Earlier provider-only checks admitted epoch 1
  before discovering corruption; the regression-first correction now leaves
  admitted epochs `[0,0]` and the conversation untouched.
- Unknown provider outcome (including an untrusted token-bearing error message),
  actual helper termination after persisted attempt, lost lock nonce and a
  replaced grant all refuse. A crashed/foreign lock remains until the test
  parent verifies **all owned processes exited** and explicitly removes only its
  disposable lock; the attempt then continues to refuse. No production repair
  or lock-stealing behavior is implemented.
- Pausing after staging but immediately before rename exposed an early-fence
  defect: a newer generation was overwritten, or an owner with a lost nonce
  committed. The fixture now fences generation/attempt/nonce at actual rename
  and after access publication. Both mechanism REDs became GREEN; newer grant
  data survives and no native input is admitted.

### Storage/security qualification

The fixture reuses `publishModelConfiguration` solely as a private/atomic file
writer on disposable files, never as config preparation/Host startup. Node
builtin interception supplies **fixture-only** fault and rename-fence hooks in
isolated helper processes; no product writer Interface was added. The native
consumer runs the existing audited dsh loop with a narrow optional admission
callback. This is not a second actual Gateway/browser/persistence qualification:
that ingress evidence is the preceding Controller slice, not an implied
end-to-end production composition.

Actual Windows ACL readback checks current ownership, protected DACL and one
current-user FullControl allow rule before staged secret bytes are written.
PowerShell 5.1 cmdlet autoload failed here; pinned Desktop .NET
`System.IO.File/Directory.GetAccessControl` performs the same native readback.
POSIX ownership/mode code exists but was not executed on this Windows run.
Public reports/stdout/stderr and native files contain no refresh material;
an ambient OpenAI key is poisoned and native credential mutation is trapped.
Handled failures leave no staged credential files, and owned child handles close.

This is plaintext same-user storage, not encryption or protection from hostile
same-user code. File fsync + atomic rename and fresh-process recovery establish
controlled process-restart behavior, **not machine/power-loss or directory-flush
durability**. The fixture permits 15 seconds of lock wait for repeated Windows
ACL audits; it does not qualify the older 12-second production resolve deadline.
Missing production provider registration/fallback admission, internal-loop
expiry/auxiliary adoption and Hermes/Pi SIWC renewal remain unproven.

### Verification and environment

- Selected publication/controller/SIWC/historical admission/Adapter suites:
  **48/48**, zero skips (21 + 5 + 17 + 3 + 2), in
  `publication-review-enabled-green.log`.
- Default project suite: **334/415**, 81 skips, zero failures, in
  `publication-review-default-green.log`. The pre-review checkpoints remain
  in `publication-enabled-green.log` (45/45) and `publication-default-green.log`
  (334/412, 78 skips). An initial inherited-environment run correctly failed eight
  pre-existing strict-version cases because inherited
  `PI_MANAGED_INSTALL_ROOT/current-version` now selects **1.5.0**; that red
  output remains in `publication-default-inherited-1.5-red.log`. The green run
  used a disposable managed root/junction to the actual unchanged **1.4.0**
  release, whose CLI/package version was verified. The owner's marker remains
  1.5.0, untouched. **Pi 1.5 compatibility is not established.**
- Package dry-run: 37 files, no fixture/test/vault/staging artifacts.
- Active six-path diagnostics and the final three changed-code-path probe report
  no errors; style hints remain. The `whoami /fo` typo finding was dismissed as a
  real CLI option, not silently fixed or treated as a clean verdict.
- Regression-first logs: `publication-{initial,store,snapshot,uncertainty}-red.log`,
  `publication-fence-red.log`, `publication-native-validation-red.log`, and
  corresponding green logs. The first missing-fixture RED and subsequent setup
  issues are not misrepresented as native incompatibility.

All artifacts are retained in the existing SIWC workspace. Real registration/
OIDC/OAuth, provider acceptance, managed-Host lifetime exclusion, terms/privacy/
background consent, production storage and rollout remain separate gates.
No native installation or owner configuration was changed.

## Native raw-export follow-up — 2026-11-01

The actual Adapter/Gateway/RPC cases now pass **2/2, zero skips** on unchanged
installed Hermes/Pi. The earlier blocked checkpoint below is retained as the
red regression record, not the current verdict. `canonical-transport-red.log`
reproduces the count-5/messages-4 failure before the fix; the new authenticated
export client test also failed before implementation.

The smallest supported fix is in pshermes `src/gateway.js` and `src/runtime.js`,
not Hermes and not its canonical history. When and only when native
`session.history` reports more raw rows than projected messages, the Gateway
client reads native `GET /api/sessions/{stored_id}/export`. It sends the same
process token in `X-Hermes-Session-Token`, forbids redirects, limits the read to
five seconds/16 MiB, and never includes response contents in parser errors.
Native exports stream **all stored rows**, including the hidden switch marker
and full tool/API content. The reader verifies exact stored ID, row ownership,
positive ordered unique IDs, explicit active flags and full active-row count
against the native RPC count. The runtime re-reads the display projection after
export and refuses a changed snapshot, then passes the complete active raw rows
to the **unchanged strict `historyFingerprint`**. A partial export is not accepted
and no native response is replaced with a fabricated transcript.

Normal equal-count histories retain the existing projection fingerprint verbatim;
there is no mapping migration or silent re-baseline of an established view.
The pre-existing projection-only/tool-output limitation on that normal path is
unchanged. Raw fallback does not convert every legacy checkpoint into a full
canonical digest.

The fixture exposes the **unchanged native REST export handler** alongside the
unchanged native WebSocket handlers, with private fixture-header authentication;
it does not simulate exported rows or claim full dashboard authentication.
Same-model reselect still uses native `config.set`, including its hidden marker.
It now settles and resumes the same stored session for a third input, retaining
model/provider/High and conversation context. Following independent review, every
foreground HTTP request now independently asserts its outgoing model and High
reasoning. The second (warm renewal) and third (reconnected) requests must retain
all prior user messages and distinct numbered assistant replies in order, not
merely contain the first input substring. Both harnesses refuse refresh failure
and replaced grants **before `runtime.submit`**, with unchanged native requests,
mapping/pending state and display events. There is no native refresh or native process restart for
routine renewal (the separate Pi transport-reconnect test deliberately replaces
its RPC child). The prior-input auto-title/cached-auxiliary observation
below remains a limit, not an all-request token-adoption proof.

**Explicit limits:** a single-session export does not prove compression ancestry,
so a nonempty `parent_session_id` refuses this fallback. Missing endpoints,
malformed/truncated exports, wrong IDs, missing active flags, count disagreement,
redirects and oversized bodies also fail closed. Compressed/branched sessions,
named-profile multiplex, export consistency under concurrent out-of-band writes,
and background/auxiliary-cache invalidation are not qualified by this slice.
These refusals do not delete/repair history or fall back to stale auth. No actual
OAuth store/helper/publication/admission coordinator has been delivered.

A proposed `session.close`/`resume` credential reset was rejected on source
inspection: native close runs end hooks, commits memory and can interrupt child
work. It was **not** adopted as routine OAuth renewal.

Fresh evidence after the fix:

- Actual Adapter cases: **2/2 pass**, zero skip.
- Unchanged-native mechanism cases: **3/3 pass**, zero skip.
- Default installed-native-enabled combined-package suite: **334/372 pass**, zero
  fail, **38 skip** (28 opt-in contracts plus ten browser cases); this is not a
  substitute for enabled acceptance. The adapter's own `npm test --
  --test-concurrency=1` also passes **314/352**, zero fail/38 skip; the combined
  command additionally runs the bridge package's 20 tests.
- New boundary regressions: wrong identity, incomplete rows, lineage, duplicate
  IDs, absent active flag, HTTP failure, redirect, redacted parse failure and size
  limit are refused. Public Agent tests show same-count hidden-row edits and
  projection changes during export block dispatch without pending/event mutation.

Package dry-run has 37 files and excludes fixture/private artifacts. Installed
Hermes source remains clean and exact fixture-runner checks found zero children.
Active LSP probes on six changed source/test paths report no findings but all
are **inconclusive**, not certified clean; the four fixture/test probes after the
review fix are also inconclusive with no findings. Independent review of
`506b244..bb7d6b6` found no established product correctness/security defect, but
blocked acceptance on one Important/P1 test gap: outgoing model/effort and full
prior context were not asserted. That finding is fixed in one parent-led pass:
stronger assertions fail **2/2** with the old capture records, then pass **2/2**
with actual wire model/effort/messages recorded. Five deliberate corruptions
(wrong model, wrong effort, missing warm-input user context, missing warm-input
assistant context, and missing the second assistant reply after reconnect) each
make the same acceptance oracle fail. No second independent review was run.
Fresh post-fix mechanism tests pass **3/3** and the combined suite remains
**334/372**, zero failure/38 skip. No qualifying minor findings were deferred.

The review's declined areas remain explicit exclusions, not accepted production
support: OAuth core/store/CLI/publication and complete dsh controller; real
operations/owner config; full dashboard auth/WebUI; named profiles, concurrent
external edits and full lineage; internal-loop renewal/auxiliary adoption; older
native-patch experiments; independent process/source/diagnostic certification.
Parent source/process checks were rerun, but do not turn inconclusive LSP probes
into a clean certification. Real authentication and owner WebUI rollout remain unauthorized and
untouched; provider/client registration, reliable stopped-Host ownership,
production snapshot publication/concurrency and complete dsh controller integration
remain separate gates.

## Actual Adapter transport checkpoint — 2026-11-01 (historical: b4129eb)

The owner authorized the [Adapter/Gateway supplement](../superpowers/plans/2026-11-01-codex-adapter-admission-contracts.md).
Its enabled `test/codex-adapter-contract.test.js` is **1/2 pass, 1 fail, zero
skips**. Keep the Hermes failure enabled and visible; the earlier 3/3 mechanism
spike below is not actual Adapter acceptance.

**Pi — PASS for the tested RPC composition.** The real `createPiRuntime`,
`startPi` and `connectPi` launch installed Pi 1.4.0 with the existing production
change observer and a managed-only fixture Codex Provider. A scrubbed child
environment isolates native auth/settings/sessions. The Provider reads a synthetic
access-only snapshot and retains native Codex SSE transport; only final HTTP is
intercepted. Two inputs use one warm process across one central renewal. The
fixture then closes/awaits that child and recreates the actual Adapter; native RPC
restores the same stored session and its history for a third input. Model/provider
and high effort survive; all three captured requests have matching access/account
headers. Failed renewal and grant replacement are checked **before `runtime.submit`**:
zero additional prompts, unchanged mapping/pending state and unchanged display
history. A guard inside the RPC `prompt` request alone would run too late, after
pending-state mutation. There are zero native refreshes/forbidden network attempts.
This is fixture-only admission orchestration, not product OAuth integration.

**Hermes — BLOCKED at history checkpoint after renewal.** The real production
`createRuntime` and `connectGateway` communicate over an authenticated loopback
WebSocket with installed `tui_gateway.ws.handle_ws`/`server.dispatch`. The fixture
app mounts the native Gateway handler; it is not a full dashboard-server/auth or
WebUI test. Session/agent creation, `config.set model`, reasoning, prompt and
history handlers are native, not fake RPC responses. A real same-provider/model
reselection adopts the new synthetic string access token; two native model
requests are captured with matching bearer/account headers. However, that
reselection also appends the native hidden model-switch marker. After the second
prompt, `session.history` returns **`count: 5` but four projected `messages`**.
`src/mapping.js:historyFingerprint` requires equal counts, so the actual Adapter
refuses settlement with `Hermes returned incomplete history; recovery required`.
Hermes reconnect and the later refusal assertions are therefore **not verified**.
One run also captured an overlapping `auto-title` request from the prior input
using the previous access snapshot after publication of the new one. Native
call-stack instrumentation identifies it separately from the two foreground
`run_codex_stream` calls; it does not control authentication. The fixture retains
that measurement rather than disabling title generation. Thus foreground adoption
does not establish that cached background/auxiliary clients immediately adopt a
published token, nor provider acceptance of the previous token. No per-request
renewal/background-cache guarantee is implied by session/input-only checks.

The mismatch is source-confirmed: native `methods_session.py` counts the raw
history while `_history_to_messages` hides the model-switch marker. Do **not**
patch Hermes, strip/rewrite the marker, replace native history responses in the
fixture, bypass pending guards, or merely ignore count differences to pass this
case. A safe pshermes-side history verification contract must be settled first;
the production fingerprint and its strict tests remain unchanged in this commit.

Isolation: only a private loopback test listener is allowed; external inference
and catalog HTTP are intercepted and native children/outbound sockets are denied.
The child-only `PYTEST_CURRENT_TEST` disables Hermes' native banner update
prefetch, whose background git spawn was correctly caught on the first attempt.
No installed source or owner environment is modified. Both fixture transports
are torn down by their exact handles; no fixture Python process remained. Package
dry-run has 37 files with fixture/private artifacts excluded; `git diff --check`
passes. Active diagnostics confirm the two Python files clean; three JavaScript
checks are inconclusive. One prior fixture JSON-parser finding was explicitly
marked false-positive because malformed synthetic transport input should fail
that test; it is not a claim that the full workspace is diagnostic-clean.

Regression evidence: unchanged-native mechanism tests still pass **3/3**.
The default full suite passes **330/368**, zero failures, **38 skips** (the 28
opt-in contracts, including this failed Hermes case, plus ten browser tests).
That default green run does **not** clear the enabled transport gate. Durable
core/CLI/UI, complete dsh composer/controller admission, secure atomic snapshot
publication, concurrency, independent review, real authentication and deployment
remain unverified/unstarted as applicable. The dsh native AgentLoop mechanism
from the preceding checkpoint is retained, not promoted to full composer coverage.

## Adapter admission amendment — 2026-11-01

**Current owner direction:** check centrally at native session start/resume and
immediately before every user input in the pshermes Adapters. Do not adopt Hermes
source modifications. This supersedes the previous every-internal-model-request
requirement; renewal during an already-admitted long tool loop is not guaranteed.
A failure must not trigger automatic prompt replay, a new conversation, history
rebinding, or a runtime restart. The earlier source patch remains an unadopted
experiment, not a delivery prerequisite.

New `test/codex-admission-contract.test.js` runs fixture mode `admission` against
**unchanged installed** Pi 1.4.0, dsh rc.3 and Hermes d923a5e. The three tests first
failed before admission mode existed, then passed **3/3, zero failures/skips**.
Each fixture simulates two session admission checks (start/resume), two input
checks and one successful same-account renewal; failed refresh and changed grant
refuse before additional dispatch. Native OAuth refresh is trapped. Only the
fixture's explicit admission checks can refresh, not metadata or model reads.

- Pi uses the real AgentSession/Provider extension and the existing change
  observer. The Provider reads an admitted in-memory access snapshot, not central
  resolve; one native tool continuation uses that same snapshot, followed by a
  second admitted prompt with the renewed token and matching account header.
- dsh uses the real built-in provider/AgentLoop and access-only credential
  reference. The per-model waterfall does not resolve in admission mode. Two
  admitted prompts retain the session; a tool continuation consumes the snapshot.
- Hermes uses the installed runtime resolver, native model-selection function
  and `AIAgent.switch_model`/`run_conversation`, **without a ProviderProfile plugin
  or auth HTTP hook**. It publishes a synthetic string access token to temporary
  provider config and explicitly reselects the same native provider/model to
  reacquire credentials and rebuild the client. Two native prompts preserve
  session ID and prior conversation history. Main requests and an auxiliary
  request carry matching bearer/account headers; native provider/model and high
  reasoning remain unchanged. Pass both the keyed provider map and native
  `get_compatible_custom_providers(config)` as the Gateway does: passing only the
  bare provider name had changed native identity, caught by a new assertion.

The offline harness intercepts only final inference and model-metadata HTTP
transports, denying real sockets/children and owner-secret reads. Model selection
also consults models.dev and the provider `/models`; fake metadata responses keep
those lookups offline without replacing selection or client construction. The
fixture's plaintext temporary access-only config is **not** a production secret
publication/permission/atomicity implementation.

**Limits and next work:** these are mechanism spikes, not production Adapter
integration. `sessionChecks` simulate admission; no actual Gateway `session.resume`
or Pi RPC reconnect was executed. Hermes model selection was invoked directly,
not through the complete `config.set` handler/transport. Verify that round trip,
protected access-only publication and cache invalidation, Pi child-process IPC,
exact identities/efforts/history, stale auxiliary caches, concurrent sessions and
busy admission before adopting these Interfaces in product code. Do not call
session resumption, crash safety, production logout, provider entitlement or the
whole OAuth gate verified. Durable store/core/CLI work remains unstarted; provider
client-registration and reliable stopped-Host ownership gates remain unresolved.

Regression checkpoints: installed-native default suite **330/366 passed, zero
failures, 36 skips** (26 opt-in contracts and ten browser cases). The combined
old/new native suite passed **26/26** with `--test-concurrency=1` against the
historical patched replay; that is fixture compatibility evidence only. An
oversubscribed run alongside the default and unchanged-source suites hit the
existing 30-second child deadline and then Windows temporary-directory cleanup
`EPERM` (**25/26 pass**). No fixture Python process remained. Keep that failed
log and run these heavyweight native suites serially; this does not establish
concurrent-session readiness. The new **3/3 unchanged-source** run, not the
patched replay, is evidence for this admission approach.

`git diff --check` passed; package dry-run includes 37 files and excludes test,
fixture and private artifacts. Active changed-path diagnostics confirmed Python
clean; the two JavaScript checks were inconclusive (push-only server), not a
blanket clean result. No independent review or live authentication was performed.

## Historical request-time experiment (superseded)

**Historical latest checkpoint:** an owner-authorized **disposable patched Hermes
copy** passes **23/23 contracts, zero failures/skips**; the full suite against
that copy passes **353/363, zero failures, 10 existing browser skips**. The
unchanged installed Hermes still fails **5/12 Hermes cases** (7 pass), including
the new required-primary-initialization refusal regression. The earlier unmodified-source full checkpoint was
347/359 pass, 2 fail, 10 skips before those two new cases existed.
**Patched-copy success is not installed support or delivery.** Pi/dsh native tool
loops are verified. The real Hermes Agent Loop and the two selected required
primary setup-failure paths are now proved against the patched copy. Required
profile registration/lookup admission and supported native delivery remain
unproved. Durable core/CLI work has not started.

**Subsequent planning update (not a new test run):** the owner confirmed renewal
before every model API request, including within a tool loop. The
[request-time renewal contract plan](../superpowers/plans/2026-10-31-codex-request-renewal-contracts.md)
now tests existing native extension candidates: dsh's `llm/stream` waterfall plus
access-snapshot reference reads, Pi's metadata/request auth split without a dummy
stored grant, and Hermes ProviderProfile client extras plus HTTP request hooks.
At that planning checkpoint these were source-supported candidates, not positive
execution evidence. The follow-up measurements below supersede that checkpoint
only for the paths explicitly exercised.
The rejected paths below are not evidence that central token reuse is impossible.
Also distinguish snapshot reads from refresh-capable resolution: metadata must
not refresh, but merely reading a committed access snapshot is not itself a
refresh. Routine-renewal tests will keep one account; account replacement has
its own generation-refusal scenario.

## Disposable Hermes correction — verified, not installed

The owner explicitly approved testing a small Hermes correction on an isolated
copy only. All test copies are tracked-file archives of installed source commit
`d923a5eb487a17c0a68801bba9ef0f56c81040a8`; no installed source, standalone Pi,
real credentials, running Host or owner configuration was changed. The replayable
[Hermes patch](../patches/hermes-d923a5e-auxiliary-client-extras.patch) is evidence,
not an automatically applied runtime patch or an approved production fork.

The patch moves the named-custom wire builder into
`agent/auxiliary_named_custom.py` and passes provider identity from both callers.
It obtains `ProviderProfile.build_client_kwargs_extras` before the ordinary
OpenAI client is constructed. Existing native URL/query/header handling and
Codex wrappers stay in place; explicit credentials/endpoint/entry headers win
over profile defaults. The helper move keeps the already oversized native facade
from growing, following the upstream agent instructions. No LLM/Agent Loop is
replaced, no new dependency is introduced, and no auth is injected into the
transport-only capture.

Regression-first observations:

- Pristine archive: **6/10 Hermes cases pass, 4 fail**. The original sync/async
  hook tests measure zero checks; new cached-client and hook-construction refusal
  assertions also fail. A final run against unchanged installed source reproduces
  exactly those four failures before the loop/primary-initialization additions.
- Initial patched copy: **10/10 Hermes cases pass**. Each sync/async Codex auxiliary
  request performs central validation, carries current matching bearer/account
  headers plus the explicit routing header, and preserves model/high reasoning.
  Cached auxiliary clients refuse failed renewal and grant replacement before
  transport. A profile kwargs-construction RuntimeError refuses resolution rather
  than returning an unprotected named-custom auxiliary client.
- Profile defaults deliberately supply a foreign base URL and a different fake
  API key. An initial candidate duplicated those keyword arguments and failed;
  explicit settings now merge last. Existing request assertions catch wrong
  destination/auth, not source shape.
- The exported patch was applied to a second pristine archive with
  `git apply --unidiff-zero --check`; both changed files byte-match the tested correction.
  The zero-context format avoids whitespace-only patch context in this repository.
  This first replay copy passed **21/21** native contracts and the full **351/361**
  suite with ten existing browser skips, no failures. The expanded four-file patch
  below was replayed again and passes **23/23** and **353/363**, respectively.

The fixture uses the actual Codex shim's `extra_body.reasoning` input, not the
ignored chat-style `reasoning_effort` argument. Refusal tests advance time relative
to the latest renewed expiry rather than an obsolete fixed timestamp. Separate
refusal lanes record unprotected transport attempts without an invalid SSE reply
masking the original missing-hook assertion.

### Native loop and primary initialization-failure continuation

The owner then authorized the two remaining offline mechanism probes:

- **Real Hermes turn:** actual `AIAgent.run_conversation` executes one prompt,
  dispatches a harmless `tools.registry` tool (`renewal_tick`) through the native
  executor, and continues through native Codex SSE transport. The tool advances
  fixture time from 0 to 400000; the next request resolves renewed access. Exact
  counters are one prompt/tool/refresh and two model requests/auth checks, same
  session, correct bearer/account/model/high reasoning, and a real replayed
  `function_call_output` before the final answer. No loop/SDK method is replaced.
- **Required setup failures:** fault injection at both
  `build_client_kwargs_extras` and `create_client` initially reproduced native
  fallback dispatch. The kwargs failure could send a supplied stale bearer;
  the client-factory failure could still dispatch through an already installed
  auth hook. Required setup must abort in both cases, not rely on partial setup.
  The copy-only native patch now adds a trusted provider class declaration
  `ProviderProfile.client_setup_required` (default False, not a YAML/env option).
  Managed auth profiles set it True. Their two setup exceptions propagate before
  any HTTP transport; both optional-profile fallback paths retain prior behavior.
  This tests an already resolved required profile, **not** failed/missing provider
  registration or lookup, which requires separate startup/admission proof.

The native correction now touches four files: the two original auxiliary files,
`providers/base.py`, and `agent/agent_runtime_helpers.py`. The latter remains
smaller by consolidating a repeated read-only-kwargs comment; snapshot copying
and normal error handling stay intact. A fresh tracked-file archive received the
exported patch; all four changed files byte-match the executed copy. The final
native contracts pass **23/23**, full suite **353/363**, ten existing browser skips
and no failures. Installed original source reproduces **7/12 Hermes pass, five
failures**: auxiliary sync, auxiliary async, cached auxiliary refusal, required
primary setup refusal, and auxiliary setup refusal. Those remain real acceptance
failures, not characterized-away successes.

Fixture boundaries and limits:

- Supported temporary-home settings disable tool deferral, Python environment
  probing, compression and background review for this narrow loop test. Earlier
  apparent two-request success was merely a retry after a missing-tool fixture
  assertion; mandatory actual tool count/replay assertions correctly rejected it.
- Native pricing may probe `/models` after inference. Only its final default
  HTTPTransport is replaced with an offline fixed-endpoint GET reply. Inference
  still uses the profile-owned request hook and MockTransport, and catalog reads
  never invoke central resolution. Live pricing is not established.
- Windows native Relay initialization creates more asyncio wakeup socketpairs.
  The audit guard permits a connect only when its immediate caller code object is
  the exact stdlib `_fallback_socketpair`; this does not allow arbitrary loopback
  destinations. The OS null device is also allowed. All provider sockets, children,
  owner configuration reads and non-temporary filesystem writes remain denied.
  Cleanup also asserts the forbidden-operation count is zero.

### Reproduce without altering an installation

From this worktree in Git Bash, choose a **new, empty** destination. `source` and
`copy` must be native absolute paths accepted by the configured Windows Python:

```bash
source='C:/path/to/hermes-agent'
copy='C:/path/to/new-disposable-hermes-copy'
patch_file="$(pwd -W)/docs/patches/hermes-d923a5e-auxiliary-client-extras.patch"
test ! -e "$copy" || exit 1
mkdir -p "$copy"
git -C "$source" archive d923a5eb487a17c0a68801bba9ef0f56c81040a8 | tar -xf - -C "$copy"
git -C "$copy" init -q
git -C "$copy" apply --unidiff-zero --check "$patch_file"
git -C "$copy" apply --unidiff-zero "$patch_file"
# Also configure the explicit native Python, Pi CLI and dsh entry paths.
export PSHERMES_CODEX_CONTRACT=1 PSHERMES_HERMES_SOURCE="$copy"
node --test packages/pshermes-hermes-adapter/test/codex-native-contract.test.js
node --test packages/*/test/*.test.js
```

No upstream Hermes pytest suite was run: the installed dependency-bearing venv
has no pytest, and nothing was installed into it. Source diff checks and package
dry-run pass; the adapter package still has 37 files and ships neither fixture
nor patch/private artifacts. Active diagnostics do not establish a blanket clean
upstream tree: the 8k-line facade exceeds the 5k LSP probe limit and initial editor
checks include existing upstream/dependency-resolution findings. The small new
helper has no reported active errors; remaining inconclusive diagnostics are not
a clean result.

**Task 3 and overall Gate 1 remain BLOCKED.** A supported adoption/delivery path
for this native correction and required-profile registration/lookup admission
proof are still required. Generic AsyncOpenAI rebuilds, production helper IPC,
provider/client-registration acceptance and reliable managed-Host absence are not
established by this experiment. No core/store/CLI,
login, push, merge or rollout follows automatically.

## Historical request-time renewal follow-up: Hermes partial result

Five new Hermes cases were observed RED before the selected fixture path existed.
The resulting Hermes group passes **6/8** with two genuine acceptance failures,
not skips. The three older rejected-path/leaf cases remain explicit
characterizations; they do not replace selected-path acceptance.

A temporary `$HERMES_HOME/plugins/model-providers/pshermes-codex-fixture/`
plugin registers a native ProviderProfile. Native discovery and
`resolve_runtime_provider` resolve its named `codex_responses` route. The profile's
`build_client_kwargs_extras` supplies an HTTPX request hook to the **normal native
primary OpenAI client builder**. Two requests from that cached client obtain
matching Authorization/account headers across one same-account renewal. Failed
renewal and grant replacement refuse before transport. Foreign-host and redirect
targets refuse before credential resolution/foreign dispatch. Metadata lookup and
an unrelated provider do not call central resolution; native refresh functions
are trapped. This is primary client/SDK construction evidence, **not a full
Hermes Gateway/Agent Loop/tool-loop run**, nor a production private-helper IPC test.

The uncovered paths are concrete native auxiliary construction calls:

- `agent/auxiliary_client.py:_named_custom_openai_wire_client` creates a client
  through `_create_openai_client` without consulting the ProviderProfile's client
  extras. The selected primary request hook is therefore absent.
- A named custom `codex_responses` route wraps that client in
  `CodexAuxiliaryClient`. The async route becomes `AsyncCodexAuxiliaryClient`,
  which offloads the same sync wrapper to a thread; it also lacks the hook.
  This is not a separately proven generic AsyncOpenAI rebuild defect.

The fixture executes native `resolve_provider_client` and both native auxiliary
`chat.completions.create` methods, not merely the wrapper constructors. The final
HTTP transport alone is replaced with MockTransport (offline HTTP 400): one sync
and one async request reach that transport with **zero central request checks**.
Both assertions require one check and fail. This identifies one propagation gap
exercised through two entry points. The primary hook itself is viable; do not
promote this missing propagation into a claim that all central integration is
impossible.

The smallest change to evaluate next is native auxiliary construction reusing
provider-owned HTTP client options/request hooks and preserving them through its
async route. Do not patch installed source, replace the inference protocol,
quietly inject hooks into the test's transport-only capture, or declare the
missing paths unsupported without owner approval. Profile-construction fallback
fault injection, full native Hermes tool-loop coverage and generic async clients
also remain unproved. Task 3 is **BLOCKED, not complete**; no task-done line exists.

Fixture-only startup adjustments: request a newly installed provider by its bare
alias once to trigger supported discovery (an already cached `custom:` miss may
return the generic profile); use native auxiliary `.chat.completions`, not the raw
`.responses` surface; bootstrap Windows asyncio's private loopback wakeup socketpair
before native audit trapping, then deny all native socket/child attempts. This
stdlib-only local wakeup pair makes no provider connection. Native source tracked
files remain unchanged. Python `-B` and temporary-home write auditing stay active.

## Request-time renewal follow-up: dsh

Selected dsh cases and retained rejected-path characterizations pass **7/7**,
zero failures/skips. Four new cases were observed RED before their native
composition existed, then GREEN. This is positive evidence for a different
supported path, not permission to refresh from metadata reads.

The fixture mounts real installed Cordis services: SessionProjectionRegistry,
SessionStore, LlmRuntime, SystemPrompt, ToolRuntime, AgentRegistry, and AgentLoop,
plus the actual `llm-pi-ai.apply` provider. A harmless registered tool advances
fixture time; one native `Agent.followup` runs two model requests with one tool
call between them. Two central request checks produce one renewal, with unchanged
session/model/high reasoning and no native refresh. No substitute Agent Loop or
LLM Adapter is registered.

The native `llm/stream` waterfall resolves central access auth before `next()`;
the managed credential reference returns only the last committed access snapshot.
An absent snapshot returns no catalog models. An expired snapshot still permits
static catalog presence without calling central resolve/refresh or any provider.
Only the next actual model request renews. Direct `llm.stream` and
`prepareCall(...).stream(...)` both pass through the native waterfall. Two concurrent
requests at the next expiry produce two request checks/transports and one central
renewal. Frozen request input is unchanged. Failed renewal and grant replacement
refuse before dispatch; an unrelated route does not enter central resolution.

Default installed-native suite at this checkpoint: **330/354 passed**, zero
failures, **24 skips** (fourteen contract opt-ins plus ten existing browser cases).
That is not the all-Harness gate: selected Hermes cases are still incomplete.
The initial Cordis composition error was a missing declared `inject:['llm']` on
the test wrapper (and `inject:['tools']` for its tool registration), corrected
without modifying native packages. Native SSE construction/loop is exercised;
provider availability, production cross-process snapshot publication, retry-plugin
composition and WebSocket transport are not established by this fixture.

## Request-time renewal follow-up: Pi

The selected Pi candidate now passes **4/4** enabled Pi cases (including the
older direct-transport case), zero failures and zero skips. Three new assertions
were observed failing before the fixture implementation, then passing.

A real native coding-agent `AgentSession` receives one `prompt`; its intercepted
Codex SSE response calls the harmless `renewal_tick` tool. The native tool loop
executes that tool, advances fixture time from 0 to 400000 ms, then makes its own
second model request. The fake authority renews token A (expiry 600000) to token B
before that request. Both tokens belong to the same fake account. The session ID
is unchanged: **one prompt, one tool call, two request-auth checks, one central
renewal, zero native refreshes/credential writes/process restarts**.

Registration uses `createAgentSessionServices` with an inline
`pi.registerProvider(Provider)` factory before model selection. The registered
provider retains native Codex streams/models and OAuth subscription metadata;
`auth.apiKey.check` returns metadata without resolving access auth, and
`auth.apiKey.resolve` delegates to the central fixture. The native CredentialStore
is empty; no synthetic stored OAuth grant is needed. `isUsingSubscription` stays
true. The actual pshermes change-observer file is loaded beside this extension
through the native resource loader, not reimplemented by the test.

A subsequent direct `ModelRuntime.completeSimple` call also resolves current
auth. A deliberately failed central renewal and a replaced grant generation both
produce native error results without another intercepted HTTP request. Native
login/refresh/store mutation callbacks are trapped. Transport is native Codex
**SSE**; WebSocket coverage is not established. This does not implement durable
central storage, private helper IPC, production admission or owner deployment.

The installed-native default suite at this checkpoint passed **330/350**, zero
failures and **20 skips** (ten contract opt-ins plus ten existing browser cases).
That baseline does not prove the still-incomplete dsh/Hermes selected paths.
Fixture startup issues were resolved without native patches: installed Pi uses
`typebox`, not the older example's `@sinclair/typebox`; the existing observer must
load through Pi's aliased extension loader; and installed `bindExtensions` needs
an explicit `{}` bindings object. These were fixture/API-usage failures, not
provider failures. SDK documentation and connected examples/declarations were read.

## Historical execution and safety

The exact opt-in command was run with explicit installed paths:

```sh
PSHERMES_CODEX_CONTRACT=1 node --test packages/pshermes-hermes-adapter/test/codex-native-contract.test.js
```

Required environment: `PSHERMES_PI_CLI` (installed `dist/bundle/cli.js`),
`PSHERMES_DSH_ENTRY` (`lib/bin.js`), `PSHERMES_HERMES_PYTHON` and
`PSHERMES_HERMES_SOURCE`. Each probe runs in a temporary HOME, isolated from
owner settings/authentication. Only executable-location/platform environment
variables are inherited, not provider credentials. Network/socket/child-process
attempts are denied; native Pi/dsh HTTP is captured in an in-process fake fetch
returning an offline HTTP 400. JWTs contain fixture account names only. No login,
live refresh, provider inference, installed-package patch or owner-file mutation.

- Initial run before the fixture existed: five missing-fixture failures.
- Initial frozen enabled gate: **5 total, 2 pass, 3 fail, 0 skip; exit 1**.
- After the owner's continuation request, deeper record/client-builder probes:
  **7 total, 3 pass, 4 fail, 0 skip; exit 1**.
- Installed-native baseline suite, with this opt-in disabled: **347 total,
  330 pass, 0 fail, 17 skip**. The skips include all seven contract cases
  and ten existing browser cases. This green baseline does **not** pass Gate 1.
- Permission-before-write/atomic vault publication are untested: no vault exists.
- No native grant was copied or stored. Request capture proves routing/auth
  construction only, not account entitlement or backend response compatibility.

## Exact observations

| Contract | Observation | Gate status |
| --- | --- | --- |
| Native Pi request auth and subscription | Two access-token/account epochs reach captured Codex SSE transport; subscription metadata retained and stale adopted generation refuses request resolution | PASS for this candidate only |
| Native dsh direct Codex request | Built-in provider without explicit API override reaches capture with each epoch and rejects revoked request auth | PASS for request candidate only |
| Metadata-only catalog | dsh `listModels` calls the same request credential resolver once | FAIL for reference-based candidate |
| dsh native grant record | Catalog avoids resolution, but an expired record starts native SDK OAuth refresh outside the central authority | FAIL for stored-grant candidate |
| Hermes callable/account headers | Real native builder and OpenAI SDK send current bearer, but account header is absent for both epochs; string control succeeds | FAIL for callable-only candidate |
| Cached credential generation admission | Hermes returns the old helper bearer after helper/account replacement, without invoking the helper again | FAIL for helper-only candidate |
| General managed-Host absence | Existing startup only checks explicit `--stopped` and Hermes discovery; no verified managed-dsh owner/absence contract | UNRESOLVED |
| Public OAuth client-registration use | Official authentication docs do not establish third-party reuse approval for the selected legacy Codex registration | UNRESOLVED, not a claim of prohibition |

### Pi 1.4.0

The probe executes native coding-agent `ModelRuntime.create({credentials,
modelsPath:null, allowModelNetwork:false})` and
`registerNativeProvider(provider)`. The extension-facing equivalent is the native
`registerProvider(Provider)` path; production extension composition is not tested.

It preserves `openaiCodexProvider()` identity, static catalog and native
transport. A disposable `auth.oauth.toAuth` delegates to fixture central request
auth while `refresh` refuses native refresh. Its in-memory CredentialStore holds
only a synthetic non-refreshable metadata marker, never an actual grant or bearer.
This keeps `isUsingSubscription('openai-codex') === true`. Catalog initialization
and offline refresh do not invoke request credential resolution. This marker and
wrapper are **test-only candidate mechanics**, not an approved product storage
format or a second refresh authority.

Native `completeSimple` dispatch constructs exactly
`https://chatgpt.com/backend-api/codex/responses`, matching bearer/account headers,
model `gpt-6.1-sol` and reasoning `high`; `off` remains unsupported. Two epochs in
one long-lived runtime are captured. Changing the fixture adopted generation
refuses before a third HTTP request. This is request-resolution refusal, **not**
proof of admission across coding-agent turns, commands or background entry points.
No WebSocket or successful provider SSE response is claimed.

### dsh / llm-pi-ai 0.2.1-rc.3

The probe calls public `apply(ctx, Config(...))` with a disposable Host-service
boundary, obtaining the actual registered `PiAiAdapter`. Configuration retains
`openai-codex`, supplies `models:[{id:'gpt-6.1-sol'}]` and a dummy `apiKeyEnv`, and
**omits** `api`. `supportedProtocols()` does not include
`openai-codex-responses`; an explicit generic protocol override is not viable.
Actual profile resolution/native provider composition and request streaming run.

`ctx.credentials.resolve(ref)` is called during both `listModels(provider)` and
stream consumption. `prepareCall` alone does not resolve the credential. The
resolver receives no metadata/request purpose discriminator. A central resolver
that may refresh therefore cannot safely serve both call sites. Returning a
stale token merely for catalog calls cannot be chosen reliably at this interface.
No live refresh was performed: the failure is entry into request resolution,
which makes a future refresh-capable bridge unsafe for metadata-only reads.

The continuation also tests the native grant-record alternative without an
`apiKeyEnv`. Its catalog performs zero request credential resolutions. However,
`readRecord` returns a synthetic expired grant, and streaming reaches
`modifyRecord` followed by native pi-ai's token-endpoint call: **one native refresh
attempt, zero central refresh calls, zero inference requests**. The fake transport
returns HTTP 400 before any real dispatch. Thus this straightforward record path
restores native refresh ownership, not central ownership. Returning fresh tokens
from `readRecord` would instead turn a documented stored-record read into a
refresh-capable operation; no supported request-purpose distinction was found.
This does not prove all record-based designs impossible, only rejects this one.

A minimal upstream candidate is to separate side-effect-free availability/check
from request credential resolution in `PiAiAdapter.listModels` and the plugin's
credential integration. Its exact return/error semantics need a design and native
contract test; do not use timing, stack inspection, dummy refresh tokens or a new
inference adapter to distinguish calls. A supported native-record alternative
remains unproven, not ruled out.

### Hermes d923a5e

The installed `agent/command_token_source.py` and `agent/codex_headers.py` run as
leaf modules. Only the external helper boundary `_mint` is replaced with fake
access-token/TTL output, and the clock is controlled. Thus the probe checks native
cache/account extraction, **not** command shell quoting, served-profile environment,
private helper execution or complete `codex_responses` client construction.
These original leaf checks remain separately passing and are no longer used as
a placeholder for the newly executed client-builder gate.

`CommandTokenSource.cache_identity` does not mint. First access mints one bearer;
changing helper output/account immediately still returns the old bearer. After
simulated expiry it invokes the helper again. Account headers parse correctly.
No app-server or other child process is launched.

The continuation locates the installed Hermes dependency environment's
`venv/Scripts/python.exe`; unlike the bare bundled interpreter, it provides
`openai` and `httpx`. A separate `codex-hermes-client.py` probe imports the actual
`agent.agent_runtime_helpers.create_openai_client` and invokes the real OpenAI
SDK's `responses.create` using `httpx.MockTransport`. It exercises construction
and both request epochs, not a full `AIAgent` turn or named-provider resolution.
The string credential control includes `ChatGPT-Account-ID`. A callable
`CommandTokenSource` updates Authorization on expiry, but **neither captured
request includes the matching account header**. Both requests target exactly
`https://chatgpt.com/backend-api/codex/responses`, with correct current Bearer.
The cause is native `codex_account_headers` accepting only strings during client
construction; preserving a callable into the SDK does not derive account headers.
A constant generated account header would also become stale across account
replacement; request-time identity/admission needs a verified native hook.

Only version discovery (which otherwise shells out to git), lazy logger lookup,
and the external helper are replaced. Transport/auth client code is real.
`HERMES_DISABLE_LAZY_INSTALLS=1` prevents source-update preparation in the disposable
home, and Python `-I -B` explicitly disables bytecode writes (isolation ignores
`PYTHONDONTWRITEBYTECODE`). Audit hooks refuse network, child processes, owner
secret reads and writes outside the disposable home. Initial probe runs correctly
refused git/runtime-preparation subprocess attempts; those runs were not transport
successes. No installed package was modified.

Provider-scoped turn admission remains unverified. The client-builder gate now
fails on the concrete missing-header assertion, not a hardcoded unproven flag.

Helper timeout is 15 seconds, native known-TTL leeway is 60 seconds, and missing
TTL is cached for 900 seconds. A 12-second central helper deadline alone cannot
invalidate cached access or stop new managed turns. A future controller must prove
all native request-entry admission paths; helper invocation alone is insufficient.

## Provider and stopped-owner gates

Re-read [OpenAI authentication documentation](https://developers.openai.com/codex/auth).
It describes first-party ChatGPT/Codex login, protected cached credentials and
refresh behavior. Public SDK source, client ID and transport success with dummy
credentials do not establish permitted reuse of the selected registration,
third-party support, an approved real pshermes grant, or account entitlements.
No real authorization endpoint or token endpoint was contacted.

`src/startup.js` currently requires an acknowledgement and discovers Hermes.
That is not a proof that a managed dsh Host is absent. No general supported
owner/absence rendezvous was established. The operator's private deployment
`owner.json` is not promoted to a product contract. A narrowly scoped lifetime
marker requires design/approval before CLI mutation can use it.

## Audit and next boundary

Installed Pi AI: **1.4.0**; dsh and llm-pi-ai: **0.2.1-rc.3**;
Hermes source: `d923a5eb487a17c0a68801bba9ef0f56c81040a8`.

| Artifact | SHA-256 |
| --- | --- |
| Pi `dist/auth/resolve.js` | `3fcec09018831324d9c7fb02f4aea707e8a9e4fec5a2bdf1b3d84d716fd3091e` |
| dsh llm-pi-ai `lib/index.js` | `99b5c20830a52f69641df8a18a39206079b0c725201958cce2c4a934f1d4f7cd` |
| Hermes `agent/command_token_source.py` | `09c9585755c6a5f082035240d886923130e0b07fb4a4a3619c9590e640f35da6` |

The continuation confirms both an additional dsh record limitation and a native
Hermes callable-header gap. To proceed beyond contract research, the smallest
candidate is an explicitly approved native seam change: dsh metadata-only check
versus request auth, plus Hermes request-time account headers and generation
admission. Any upstream change or managed plugin hook requires its own verified
contract, not installed-package monkey patches.

Stop here. Do not write a credential store/auth CLI or production projections to
work around a red gate. Resolve native metadata/admission/client-builder contracts,
provider registration evidence and stopped-owner design first, then repeat every
enabled case. No Pi-only delivery, copied grant, API-key substitution or alternate
Agent Loop was silently selected. The independently corrected manual-Hermes branch
can be reviewed/delivered without claiming Codex completion.
