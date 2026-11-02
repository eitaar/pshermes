# Supported ChatGPT-plan flow: provider-contract discovery

Date: 2026-11-01. **Owner subsequently approved the official SIWC design and dummy verification.**
The owner authorized investigation of actual dsh admission, concurrent token
publication, provider use and stopped-Host ownership after `e252aa9`.
No login, token exchange, refresh, inference, native modification, owner-file read
or deployment was performed. The initial research checkpoint ran no tests;
the subsequent [native compatibility plan](../superpowers/plans/2026-11-01-siwc-native-compatibility.md)
now has offline construction, native tool-continuation and terminal-response
results: Pi/dsh use existing support; Hermes uses a fixture external Provider.
The stock Hermes incompatibility remains characterized. This is not live acceptance.

## Finding

OpenAI now documents an OSS/local-app **Sign in with ChatGPT (SIWC)** flow with
application-owned dynamic registration and ChatGPT-plan Responses access. This
changes the premise of the earlier provider-registration uncertainty. It does
**not** authorize copying Codex CLI/Pi's fixed OAuth client registration or prove
that previously tested `chatgpt.com/backend-api` transport is the supported flow.
Public documentation describes support; account eligibility, actual consent,
provider acceptance and this application's compliance remain unverified.

The repository is MIT-licensed, but licensing alone does not satisfy the SIWC
terms. Do not automatically accept terms or sign in on the owner's behalf.

## Primary sources read

1. [OSS overview](https://developers.openai.com/siwc/token-sharing-open-source)
   explicitly covers open-source/locally hosted apps; defines issued per-user/
   workspace client IDs separately from stable per-installation host IDs.
2. [Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
   documents `client_id=dynamic_agent_client` only for initial registration,
   the application's own `agent_name_hint`, persistent `ext_agent_host_id`,
   browser PKCE/state/nonce, callback-issued client ID, and subsequent reuse.
   It requires `127.0.0.1` loopback, not `localhost`; the exact callback URI must
   match within each attempt. Token exchange uses the issued ID, not the
   bootstrap literal. No client secret or partner API key is required.
3. [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
   explicitly says to use `POST https://api.openai.com/v1/responses`, **not
   ChatGPT backend-api endpoints**, with `store:false`, `stream:true` and full
   required context. Account catalog is `GET /v1/models`, with `models` entries
   carrying `slug`, `display_name` and `visibility`, not the ordinary API-key
   catalog response assumption. Completion requires `response.completed`.
4. [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
   forbids HTTP `previous_response_id` and fields including `max_output_tokens`,
   `temperature`, `metadata` and `prompt_cache_retention`. Explicit system-message
   items must use instructions/developer messages instead. Function/custom tools
   need the documented namespace/additional-tools representation. Hosted
   `tool_search` and several other hosted tools are unsupported. Native runtime
   compatibility therefore needs fresh outgoing-body/tool-loop tests, not merely
   a base-URL change.
5. [Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
   requires serialized rotating-token refresh with issued client ID and resource;
   describes revocation and retaining registration/host identity at sign-out.
   Local-only logout without confirmed revocation must be reported accurately.
   Multiple registration/account handling is discussed; reconcile its requirements
   with the project's one-active-account scope before implementation.
6. [Token reference](https://developers.openai.com/siwc/token-sharing-open-source/token-reference)
   describes opaque authentication metadata, `scope`, `earliest_refresh_at`,
   one-hour access and rotating 30-day refresh tokens. Do not assume the synthetic
   `chatgpt_account_id` claim used in the legacy Codex fixture exists in SIWC.
7. [SIWC Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/)
   (page dated 2026-09-29) requires the app's own identity, supported sign-in,
   protected user-controlled local token storage, user-only use, express consent
   for background use, no paid upgrade requirement for plan use and no
   general-purpose token/API access for unrelated tools. Multi-Harness use must
   remain within the connected pshermes application, not standalone tool grants.
8. [Existing Codex auth](https://developers.openai.com/codex/auth)
   still describes first-party cached ChatGPT login; it is not the independent
   OSS client-registration contract. Context7 `/openai/codex` also returned MCP
   OAuth client-registration material: MCP registration is a different grant
   and is not evidence for SIWC provider registration.

## Design delta (owner-approved for design and dummy verification)

| Approved older candidate | Documented SIWC candidate |
| --- | --- |
| Pi AI 1.4.0 fixed Codex OAuth client | pshermes dynamic registration, issued client ID per verified user/workspace |
| `localhost:1455` callback/device-code preference | documented browser PKCE on `127.0.0.1`; no OSS device-flow support established here |
| `chatgpt.com/backend-api`, `openai-codex-responses` | `api.openai.com/v1/responses`, documented constrained Responses bodies |
| account identity parsed from access JWT | verify ID-token signature/JWKS, issuer/audience/nonce/expiry; access metadata opaque |
| static native Codex model catalog | account-specific catalog, separate capability/entitlement evidence |
| local-only logout | attempt documented remote revocation and disclose unconfirmed revocation |

Unchanged owner invariants: pshermes owns one central refresh authority; native
Pi/dsh/Hermes own inference, tools and histories; checks at session start/resume
and before user input; no inference proxy, native source patch, account pooling,
standalone Pi credential reuse or automatic prompt replay. Existing dummy
Gateway/RPC preservation evidence remains valid **for the tested old route**, not
SIWC entitlement or wire compatibility.

## dsh source orientation (not acceptance)

Installed `@deepseek-ai/dsh-api-session-controller/lib/index.js:3218` validates
prompt content/timezone and builds source, then invokes `commands.prompt`.
`lib/types/commands.js:302` resolves/activates the Agent before attachment
admission and `agent.followup`. `lib/types/agent.js` owns create/resume and
model-selection activation. A gate inserted only at `llm/stream` is too late to
prove untouched user/inbox/session state on refusal. The next isolated contract
must exercise native controller prompt plus actual native Agent, not repeat the
existing direct-AgentLoop probe. Browser/network auth and full composer UI must
be distinguished from controller-only coverage.

## Host ownership remains unresolved

`src/startup.js:24–26` currently requires the caller's `--stopped` declaration
and checks native Hermes discovery before publication; it does not acquire a
pshermes installation-wide dsh Host lifetime exclusion. `launch` spawns dsh and
forwards signals/exit, without such a guard. Native Hermes `/api/host/identity`
proves a discovered Hermes process, not absence of a managed dsh Host or absence
across a startup/repair race. The targeted dsh host-webserver inspection did not
establish an installation-wide absence contract; this is not proof that no
native mechanism exists elsewhere. Private rollout owner records remain
non-product evidence. Any new lifetime marker/exclusion design needs explicit
approval and race/crash tests before repair CLI mutation is allowed.

## Next test boundary

**The owner approved amending the login/transport candidate to documented SIWC.**
The [design amendment](../superpowers/specs/2026-10-31-central-codex-auth-design.md#approved-supported-flow-amendment--2026-11-01)
and native compatibility plan use installed ordinary Responses transports. First prove complete
outgoing body/tool-loop compatibility and truthful subscription metadata; then
actual dsh controller admission and safe concurrent access-only publication.
Keep stopped-owner exclusion as a separate gate. Do not implement or publish the
old-route auth store/CLI while this conflict is unresolved.

The offline native wire/continuation slice now passes 17/17 after review corrections; see the
[verification checkpoint](../verification/2026-10-31-codex-native-contract.md#official-siwc-candidate--offline-wirecontinuation-slice-passes).
Pi/dsh use existing native support; Hermes requires an external Provider's
request shaping and missing-terminal guard, not native source modifications.
A subsequent fixture-wrapped actual dsh Controller/Gateway admission slice now
passes 5/5 after a parent-led RED→GREEN correction of independent-review findings
(history-oracle precision and standalone guard disposal), without independent
reapproval. Physical-browser and production auth behavior are not established. Hermes/Pi SIWC renewal/reconnect, durable
publication and secure production plugin admission remain unproven in product.
The subsequent cross-process dummy slice passes 21/21 with actual filesystem
exclusion, rotating state/access publication, native consumers and failure
refusal after parent-led RED→GREEN correction of the independent review's P1
persisted-rotation oracle gap, without independent reapproval. It qualifies controlled process restart,
not power-loss durability, production latency or owner Pi1.5 compatibility.

Acceptance for this offline slice: no provider sockets or real credentials; exact
supported endpoint, `store:false`/`stream:true`, forbidden fields absent, full
history on each HTTP turn, supported local tool representation and terminal
success/failure handling. Failures must not silently fall back to API-key
billing, app-server or another Harness. Native-source changes remain excluded.
