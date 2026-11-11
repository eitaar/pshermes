# pshermes-owned Codex login and native model selection

Original design date: 2026-10-31. At that checkpoint the owner had approved design/planning, but not product execution. The recorded [Spec #20](https://github.com/eitaar/pshermes/issues/20) `needs-info` status concerned feasibility, not design approval; it is historical rather than a freshly checked remote status.

## Current implementation authorization — 2026-11-02

The owner subsequently authorized the central authentication Module, Host lifetime
exclusion and three-Harness product connection, and delegated completion without
routine continuation questions. The accepted continuation includes resolution
before **each native model request**, as well as session/input admission, rather
than the input-only experiment described below. Only access credentials reach
native providers; pshermes owns refresh. This supersedes older implementation
prohibitions and input-only scope descriptions, not the SIWC wire/security rules.

[The integration plan](../plans/2026-11-02-central-auth-integration.md) tracks the
remaining offline implementation and independent review. Real login, native-source
modification, running-environment changes and push remain excluded. Approval is
not evidence that request-time integration or end-to-end acceptance has passed.

## Historical design baseline

[Primary-source research](../../research/2026-10-31-central-codex-auth.md) distinguishes documented contracts, installed behavior and remaining verification gates. Source baseline: merged main `a4e4823461edb081ad8a09e9239845645a74cb57`. This checkout is older and contains unrelated owner changes; these new documents do not update or deploy product code.

## Approved supported-flow amendment — 2026-11-01

The owner selected the documented OSS **Sign in with ChatGPT (SIWC)** flow after
[provider research](../../research/2026-11-01-chatgpt-plan-supported-flow.md),
authorizing design and dummy compatibility verification. This supersedes the
fixed Pi/Codex client-registration, backend-api, device-code-first and local-only
logout candidates in the older sections below. Those sections retain history;
where they conflict, this amendment is authoritative. Real auth/rollout remains
separately gated.

- pshermes registers as itself with initial `dynamic_agent_client`, an opaque
  persistent host ID and its own app name. Store the returned issued client ID
  bound to verified account/workspace identity; never reuse another app's ID.
- Browser PKCE uses fresh state/nonce and an exact `127.0.0.1` callback URI.
  Verify the ID token's JWKS signature, issuer, audience, expiry and nonce and
  the granted `chatgpt.tokens.use.direct` scope before activation. No OSS device
  flow was established in the reviewed official sources. Native SDK reuse must
  satisfy these checks rather than bypass them.
- Managed inference is direct to `https://api.openai.com/v1/responses`, with
  `store:false`, `stream:true`, full HTTP context and the documented restricted
  body/tool representation. No ChatGPT backend-api, inference proxy, Codex
  app-server, native source patch, account pooling or API-key billing fallback.
- Native provider/model mappings stay separate from canonical identity. Use
  account-specific catalog data without making catalog reads refresh-capable or
  startup preflight networked. Do not silently migrate old native session routes
  or adopt standalone Pi credentials. New route compatibility needs new tests.
- pshermes alone serializes refresh using this registration's issued client ID
  and resource. Update rotating refresh/access/scopes/expiry together. Access
  metadata is opaque; no dependency on legacy Codex account-header claims.
- Attempt documented renewable-session revocation at explicit logout; preserve
  registration/host identity. Report unconfirmed remote revocation honestly.
- Keep one active pshermes account for this slice; do not build pooling or a new
  multi-account UX during feasibility tests. Resolve any official saved-account
  UX requirement before production sign-in delivery.
- SIWC use stays within the connected user-controlled pshermes application;
  background activity requires explicit consent, and plan access is not gated
  behind payment to this app. Terms/privacy/UI compliance remain release gates.

The central authority, native Harness/history ownership, start/resume/pre-input
checks and fail-closed/no-replay semantics from the amendment below remain
unchanged. Internal-loop expiry/auxiliary-cache guarantees remain outside this
slice. Product store/CLI stays gated on the new native contracts and reliable
stopped-Host ownership.

## Current owner amendment — 2026-11-01

The owner selected **pshermes Adapter admission at session start/resume and immediately before each user input**, instead of checking every internal model request. This supersedes the earlier request-time-renewal interview and its experimental native patch path. Do not adopt or require Hermes source modifications. Only pshermes owns refresh; native consumers receive access auth only. Failed renewal refuses the pending input; no automatic prompt replay, new conversation, or runtime restart. A token can expire during a long native tool loop: uninterrupted renewal inside that already-admitted work is explicitly outside this slice's guarantee.

Offline mechanism verification is authorized and has passed on unchanged installed native sources. Production Adapter/Gateway integration, durable storage, real authentication and rollout are not established by that result; see the [admission checkpoint](../../verification/2026-10-31-codex-native-contract.md#adapter-admission-amendment--2026-11-01). The earlier copy-only Hermes patch is retained as historical evidence, not an adoption dependency.

## 1. Owner-confirmed intent

- Codex is a provider/model offering, **not** another Harness or Codex CLI Agent Loop.
- pshermes owns its login and credentials centrally, like the existing central model/API-key configuration. Pi is not its ongoing authority or required import source.
- The same centrally registered Codex models should be selectable in existing Pi, Hermes and dsh Harnesses.
- Native inference, tools, session ownership and canonical histories stay with each Harness.
- Fix manual Hermes' missing model/reasoning controls, retaining the stock picker.
- Research, the recommended central OAuth design and implementation-plan creation are authorized. Product execution, real login/refresh/inference and deployment still require the subsequent execution/operational approval.

## 2. Approaches and recommendation

| Approach | Result | Trade-off |
| --- | --- | --- |
| **One central auth Module + thin native credential Adapters** | Central login/store/refresh; native inference remains direct | Recommended. Requires three different native integrations and real cache/lifecycle tests. |
| Duplicate the grant in each native auth store | Easy initial configuration | Rejected: refresh-token rotation races, multiple authorities, misleading logout. |
| Local inference gateway or Codex app-server | Can hide auth behind another transport | Rejected for this slice: a new inference path/Agent Loop conflicts with the owner's separation and adds needless maintenance. |

The owner selected this recommendation when approving the design for planning. The native Adapter choices remain subject to their explicit contract gates. Central authority means **one store and one mutation Interface**, not necessarily a new daemon: the Host and a private credential-helper process can invoke the same Module under a cross-process lock. No new listening server is needed for normal credential resolution.

## 3. Scope and non-goals

Deliver one Codex account per pshermes installation, a minimal login/status/logout card in the existing dsh WebUI's global pshermes panel, a CLI repair path, central model projections, and manual Hermes controls. A model change starts a fresh conversation in the explicitly selected Harness; an effort-only change remains in the same conversation.

Do not add a standalone app, full provider/model editor, multi-account pool, new Harness, inference proxy, automatic runtime restart/fallback, general Phase 2 generation/recovery engine, or copied native refresh-token stores. Login success does not establish model entitlements. Standalone Pi and its auth/settings files are not touched.

## 4. Central ownership and configuration

Keep `models.yml` and API-key `.env` as today's authority. Add a protected adjacent `oauth.json` owned exclusively by pshermes. This file is plaintext secret storage under owner-only permissions, **not** advertised as encryption or an OS keychain. It contains the Codex credential and minimal grant/mutation metadata; no secret values enter YAML, logs, issues, manifests, browser storage or status responses. Keep the canonical directory outside the checkout by default; add precise vault/staging ignore rules and a package-content test so neither the store nor its temporary artifacts ship in Git/npm.

Extend registry version 1 additively. Existing `apiKeyEnv` providers remain unchanged. An OAuth provider uses a mutually exclusive explicit branch, proposed as:

```yaml
providers:
  openai-codex:
    api: openai-codex-responses
    baseUrl: https://chatgpt.com/backend-api
    auth:
      type: oauth
```

For this first implementation, OAuth is supported only for canonical `openai-codex` and its verified native endpoint/transport. No arbitrary credential commands, OAuth client IDs, redirect URIs, auth URLs, aliases or token-bearing proxy endpoints may come from YAML/browser input. Managed native commands are generated from trusted absolute executable/module paths.

Models, explicit model-first routes, per-runtime defaults, exact reasoning translations and exclusions remain in the existing registry. Import the reviewed installed catalog once into those declarations; do not create another live model authority. Do not force `off` for models such as the observed `gpt-6.1-sol` where it is unsupported. Preserve existing defaults unless the owner explicitly changes them.

Preflight remains read-only and fail-fast. An **enabled** OAuth provider requires a structurally valid centrally owned grant not marked uncertain/reauth-required; an expired access token with a valid refresh structure is not itself proof the grant is unusable. Preflight performs no refresh/network probe. A disabled/not-yet-registered Codex provider must not stop a working River-only Host from showing the login card.

The owner approved this extension of ADR-0137's API-key-only `.env` credential representation for planning; it does not weaken its other invariants. Record the implementation-facing ADR amendment with the reviewed product change, preserving this approval and the remaining native/provider gates.

## 5. One deep auth Module

Proposed external Interface, used by callers and tests:

```text
createCodexAuth({ directory, oauth, store, now }) -> {
  status() -> PublicAuthStatus,
  login({ interaction, method, signal, expectedGeneration }) -> PublicAuthStatus,
  resolve({ expectedGeneration, minimumValidityMs, signal }) -> RequestCredential,
  logout({ expectedGeneration }) -> PublicAuthStatus
}
```

- `oauth` is the pinned Pi 1.4.0 native `OAuthAuth`, not a hand-written OAuth client. `store` hides lock/ACL/atomic-publication details. Fake Adapters at these internal Seams make tests deterministic.
- `PublicAuthStatus` exposes state, a non-secret grant generation and expiry metadata, not tokens, raw claims or provider error bodies. “signed in” means a grant was durably stored, not inference was tested.
- `RequestCredential` contains only access-token/request-auth material plus expiry/generation, and is available only to trusted native consumers. No public browser credential-export endpoint is provided.
- `expectedGeneration` identifies the login/account choice adopted by a running runtime. Login/re-login/logout changes it; routine refresh does not. Old runtime contexts must fail rather than silently consume another account's grant.
- Current owner decision: check at managed native **session start/resume and before each user input**, in the pshermes Adapters. pshermes refreshes only when needed under the store transaction and returns nothing until rotated credentials are durably committed. Status/catalog inspection remains refresh-free; session admission is an explicit separate operation.
- Alternatives considered: session-start-only checks miss later sends; checking each internal model request additionally covers long tool loops but required extra native integration in the attempted Hermes path. The owner chose session admission plus input admission, without Hermes source changes, superseding that earlier per-request selection. Native tool-loop and auxiliary requests consume the admitted access snapshot; expiry during an already-admitted task can fail normally and is not automatically replayed.
- One serialized central refresher; no native refresh ownership. Failed refresh or grant-generation mismatch blocks the pending session/input before native dispatch. Routine renewal should not require user re-login, manual restart, new conversation or history rebinding; actual live credential adoption must be verified rather than inferred from file publication. Account replacement/logout remain explicit distinct operations. Real authentication and owner-profile changes remain separately gated.

Use one verified ESM loading path for Pi AI 1.4.0; existing `hostModule()` uses CommonJS resolution and cannot directly resolve this import-only package. Reuse the installed SDK if its loading/version contract is reliable; otherwise declare an exact direct dependency rather than guessing transitive paths. Do not load another Cordis instance.

### Durable refresh safety

1. Acquire the cross-process lock and re-read the latest grant/generation.
2. Refuse a missing, mismatched, uncertain or reauth-required grant. Return a sufficiently valid access credential without a network call.
3. Before refresh, durably mark a refresh attempt with an attempt ID. Keep exclusive ownership across the bounded token request and final publication.
4. Invoke native `oauth.refresh`, then atomically publish the new credential and clear the attempt marker. Never report success on a failed write.
5. On a timeout, cancellation after dispatch, lost lock, crash, or unknown outcome, do **not** blindly reuse the old refresh token. Preserve an uncertain marker and require a fresh login. Known invalid-grant/reuse errors likewise require reauth. Honor explicit retry-after/rate-limit errors without an automatic retry loop.
6. A later process seeing an abandoned attempt must not assume rotation did not happen. Fencing/attempt-generation checks must stop a resumed old holder from overwriting a newer login/logout.

Reuse a mature installed lock implementation where its public loading contract is available. Do not copy Pi's best-effort/direct-write storage wholesale; retain pshermes' secure temp-file, fsync and atomic-rename behavior. Restrict Windows ACLs **before** writing secret bytes; use owner `0700`/`0600` on POSIX. Refuse unsafe ownership/symlinks. Lock/permission/persistence failure is a redacted refusal, never an in-memory-success fallback.

## 6. Login UX and repair

The global pshermes panel gets a small **OpenAI Codex** card: signed-out/signing-in/stored/reauth-required/apply-required, login method, Cancel and Log out. It is separate from dsh's own account login and from the conversation composer. It does not claim the full Phase 3 dashboard/editor is implemented.

- Prefer device-code UX when the provider permits it: display only the short-lived user code and the vetted verification URL, and let the owner operate OpenAI's page. Never collect passwords/MFA in pshermes.
- Offer browser PKCE explicitly when device flow is unavailable. Reuse the SDK's registered redirect and state/PKCE verification; do not invent a callback under the existing 3080 origin. A temporary native OAuth loopback listener is not a new application. Do not silently select another flow to evade organization restrictions.
- One pending login per provider/installation. Bind flow IDs to the authenticated owner session, expire them (at most ten minutes and no longer than the provider's limit), cancel on request/Host disposal, and discard late completion.
- Pending login interaction stays in memory; no state/verifier/user-code storage in browser localStorage. Save the grant only after completion, generation recheck and a successful atomic transaction.
- Cancel/failed login leaves an existing grant intact. A second competing login gets a conflict rather than replacing it. Login/logout racing refresh cannot resurrect credentials.
- Auth routes inherit owner authentication, require strict same-origin/CSRF protection for mutations, use `no-store`, validate bounded bodies, and return only sanitized status. Never render raw SDK errors (some include response bodies).

Proposed route family under `/api/pshermes/auth/openai-codex`: `GET /status`, `POST /login`, `GET /flows/:id`, `POST /flows/:id/answer`, `POST /flows/:id/cancel`, `POST /logout`. Only the typed native manual-code interaction may accept an answer; it is a sensitive transient value and must not be logged/reflected. For initial device-only delivery omit `/answer` until browser login is actually supported, rather than ship a dead route.

CLI repair uses the **same Module**: `pshermes auth login openai-codex --config-dir <absolute-dir> --method device_code|browser`, plus `status` and `logout`. Dispatch auth commands before normal model preflight, so missing initial OAuth does not make login impossible. It is not a general bearer-export CLI. Do not mutate a live managed configuration from the repair CLI: require the explicit stopped workflow and refuse a known running owner.

### Bootstrap, replacement and logout

First login may store credentials before Codex is enabled. Register/review the model declarations separately, then use the existing stopped preflight/publication/startup workflow. Login does not silently enable models, change defaults or restart the Host.

For WebUI re-login/logout of an adopted grant: require no active Codex work, take a provider-specific admission hold before the interactive flow, and reject busy attempts rather than queue them. Cancellation can release the hold if the generation stayed unchanged. Committed grant replacement/logout invalidates the loaded generation, blocks new managed Codex conversations/turns, and requires explicit safe application/restart. CLI replacement is stopped-only. Routine refresh of the same generation needs neither restart nor registry publication.

This narrow OAuth-generation check is necessary for auth correctness, not implementation of all ADR-0137 runtime states. Unaffected providers remain usable. Local logout is not OpenAI-side revocation and cannot recall access tokens already used by an accepted native request; do not promise immediate global revocation or automatic cancellation.

## 7. Native credential Adapters

| Harness | Proposed Seam | Must prove |
| --- | --- | --- |
| Pi | Adapter resolves central auth at session/input admission; managed-only `registerProvider(Provider)` exposes the admitted access snapshot through `auth.apiKey.resolve`, with refresh-free subscription metadata in `check` | Register before model binding; preserve model/provider, subscription and existing extensions. Verify snapshot publication to the actual RPC process; no process-lifetime command cache or native OAuth store. |
| dsh | Resolve before managed session/input dispatch; the built-in Codex provider's credential reference reads only the admitted access snapshot | Preserve the native Agent Loop, omit unsupported explicit `api`, keep catalog reads refresh-free, and cover actual managed dsh submission entry points. No refresh grant in native records. |
| Hermes | Adapter resolves at session/input admission and publishes a protected access-only snapshot. Candidate existing `config.set model` with an explicit same provider/model re-resolves credentials and rebuilds the native client; keep `codex_responses`, never app-server | Direct native model-selection/AIAgent mechanism is verified without source edits. Actual Gateway round trip, safe snapshot publication/cache invalidation, exact provider/model/effort and history preservation, concurrent sessions and auxiliary adoption still need integration proof. No auth-enforcing ProviderProfile patch is required. |

The helper may run in a separate native child process, but all mutations cross the same canonical store/lock. It prints only an access credential/expiry into the consuming process's private captured pipe, never a refresh token, browser response, shell history or user-facing command log. Its entire lock-plus-refresh deadline must fit inside Hermes' 15-second command timeout (proposed total 12 seconds); a lock wait expiring before dispatch is not an uncertain refresh.

These are admission-based candidates with positive offline mechanism evidence, not production integration. The [request-time renewal plan](../plans/2026-10-31-codex-request-renewal-contracts.md) and its disposable patch are historical, superseded experiments. Do not restart that work or use its patched-source failures as current admission requirements.

dsh's reference resolver also runs during model listing, so it must read an access snapshot only: central resolution belongs to session/input admission, not credential reads. Pi must preserve truthful subscription/auth metadata and disable native refresh ownership for the managed provider. Test actual Adapter dispatch; mechanism tests do not establish production readiness.

Hermes' native cache means credential-only configuration is insufficient for logout/account replacement: `agent.js`/runtime dispatch must check the adopted grant generation before every new managed Codex turn. Each pshermes Adapter enforces the same generation rule at session/input admission; native access-snapshot reads do not refresh or independently adopt another grant. Existing accepted work is not replayed or silently migrated. Restart clears loaded native credential consumers after a deliberate grant change. No claim of immediate remote revocation is made.

## 8. Manual Hermes model/reasoning correction

Generalize the existing manual-Pi path rather than add a different picker:

- Build manual catalogs/default selection from `central.entries[harness]` for both Hermes and Pi, independent of global model-first routes.
- Publish `/api/pshermes/hermes/models` and validated selected-model creation through `/api/pshermes/hermes/sessions`; select `defaults.hermes`, not the first registry row.
- Replace the client helper's `manualPi` boolean with a manual Harness value. A selected model posts to that Harness's endpoint; it must never follow the global DeepSeek-to-dsh route.
- Show one public canonical provider; keep native `custom:` syntax in native mappings only. Do not add a second Codex/River group for Hermes.
- Model changes create a new manually Hermes-owned session; effort-only changes use the existing `/hermes/reasoning` path and native session-scoped setter/readback. No prompt, persistent-default mutation or history rewrite.
- Fresh manual Hermes views receive a validated route pin even before lazy native start. Label pending native application honestly, not “ready”.
- Existing legacy Hermes views without a pin are not silently rebound. Expose an explicit new-conversation path; support effort mutation only after exact native provider/model ownership can be verified. A prefix alone does not authorize migration.

## 9. Implementation outline (not an execution authorization)

The product changes below belong on a fresh branch from current main after execution approval. Separate plans now cover [manual Hermes controls](../plans/2026-10-31-manual-hermes-model-controls.md) and [central OAuth contracts/core](../plans/2026-10-31-central-codex-auth.md). Each slice uses a failing test first and is independently reviewable. Native Adapter production integration stays behind the contract gate; a failed gate is not permission to guess or silently change architecture.

| Order | Files / responsibility | Acceptance seam |
| --- | --- | --- |
| 0 | Disposable contract fixtures/tests; no owner auth files. Pin native versions and verify the proposed Pi/dsh/Hermes credential hooks | Fake account-bound token reaches each native Codex request path; no real dispatch, no Codex CLI process, no native refresh-store copies. Prove dsh catalog checks do not refresh and Pi subscription reporting stays truthful; otherwise select the stated alternate Seam before expanding the integration. Resolve OpenAI client-registration gate before rollout. |
| 1 | New `src/codex-auth.js`, `src/codex-auth-store.js`, `test/codex-auth.test.js`, `test/codex-auth-store.test.js`, vault/staging ignore rules; extract a private `src/secret-file.js` from `model-configuration.js` only where it shares secure publication behavior, preserving existing errors | Login/cancel/resolve/logout via the four-method Interface; concurrent expiry yields one refresh, durable uncertainty survives crash, failed commit never returns success, permissions and generation races are covered. |
| 2 | `startup.js` auth dispatch, new `src/codex-auth-cli.js`; registry/model-configuration/native-validation tests | Login repairs a missing grant before normal preflight; enabled missing OAuth rejects all publication; old API-key providers and scoped environment scrubbing remain unchanged. No undefined `apiKeyEnv` treated as an env key. |
| 3 | Managed Pi auth extension + `pi-rpc.js`; narrow dsh credential bridge and `dsh-layer.yml`/package exports; private Hermes helper and projection | Native hooks load in correct order, no shell/config injection, no ambient/native credential shadow, no mutable installed-file edits, no plaintext OAuth env projection, exclusions do not distribute credentials. |
| 4 | `agent.js`/runtime input admission, central auth metadata and provider hold plumbing; exact tests for dsh/Pi/Hermes | Routine refresh keeps the generation; re-login/logout invalidates old native contexts before another managed turn; native caches cannot submit a new turn with an old account. Busy changes reject, no automatic restart/retry. |
| 5 | `index.js`, `conversations.js`, `client.js`, existing client/conversation/routing/runtime tests | Manual Hermes defaults/catalog, River and Codex model changes preserve Hermes, same-ID effort change/reload/readback, canonical provider display, legacy no-rebinding, native dsh/Pi regression. This slice can be delivered separately from OAuth. |
| 6 | New `src/codex-auth-routes.js`, minimal global auth card in `client.js`; browser and route tests | Owner-only login UX, cancellation, stale flow/CSRF rejection, redacted failures, no credential readback, disabled-provider bootstrap, explicit apply-required state. |
| 7 | Migration/docs, installed-contract suite, independent Standards/Spec review and separately authorized rollout | Protected backup and explicit migration of conflicting **managed** native Codex entries only; original standalone Pi/Nous/other auth and all history prefixes preserved. Actual owner-operated login/refresh/restart evidence is separate from mock tests. |

Keep helpers private unless a real caller needs an export. Do not split for line count or introduce a framework/provider-plugin system for one OAuth provider. Keep the existing routing table contract; attach canonical/native catalog metadata outside it rather than pass extra fields into its strict validator.

### Review focus and test matrix

- Two processes resolve an expired grant at once; one refresh request occurs and both use the committed result.
- Token endpoint accepted a refresh but the response or durable write was lost; a later process must not retry the old refresh token.
- Login, logout, delayed callbacks, refresh and a compromised lock race; stale work cannot overwrite/resurrect a grant.
- Native cached access credentials exist during logout/account replacement; new managed turns refuse until explicit adoption, while unrelated providers still work.
- Missing/expired/invalid/shadow OAuth, unsafe files and failed native projection never produce partial success or secret-bearing errors.
- Registry base URL/command/provider aliases, browser input and helper arguments cannot redirect tokens or execute arbitrary commands.
- Catalog load/status must not refresh or infer. A logged-in static catalog does not claim account entitlement.
- Manual Hermes selection retains Hermes even when the global route prefers dsh; effort-only changes preserve native session identity and defaults.
- API-key-only startup and existing Pi change-observer/commands/recovery/history behavior remain intact; vault/staging files are absent from package dry-run output and secret-pattern checks cover public artifacts.

Future verification commands include `node --test packages/pshermes-hermes-adapter/test/codex-auth*.test.js`, the existing configuration/client/conversation suites and `node --test packages/*/test/*.test.js`, with installed checks explicitly enabled. Browser/real-login tests stay opt-in. These commands are proposed tests, **not runs performed by this research**.

## 10. Open gates and approval request

1. Confirm acceptable use of the selected public OAuth client implementation and current provider flows; source availability is not provider approval.
2. Prove the exact three native credential hooks and login/refresh failure contract with fake credentials before choosing an irreversible bridge implementation.
3. **Approved for planning:** the central OAuth representation and narrow auth-generation/admission extension to the current startup-only slice. Detailed execution and actual native feasibility remain separate gates.
4. Choose whether CLI/core + native adapters or the auth card should be the first reviewable delivery; the recommendation is core/contract tests first, then the card, with the complete requested journey as the release gate.

The owner has approved design-to-plan progression. Review the linked plans and choose execution separately. No product code, live login, provider request, native migration, deployment or merge is implied by that approval.
