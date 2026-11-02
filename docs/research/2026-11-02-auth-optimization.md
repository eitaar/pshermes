# Multi-harness authentication audit and selected optimization

Date: 2026-11-02. Status at audit: **selected engineering proposal**.

Follow-up: the owner authorized the next central-Module implementation step.
The [core delivery report](../verification/2026-11-02-central-auth-core.md) records
that implementation, its corrected review findings and fresh tests. The full
Host/native/UI architecture below is still not implemented or deployed.
The owner delegated comparison and selection to the assistant, without another design questionnaire. This document completes that design-analysis deliverable; live authentication, native package changes and rollout are not authorized by it. It does not silently amend accepted ADRs.

## Decision in plain language

Keep the original simple design: **pshermes obtains and renews credentials once, then supplies current access credentials to managed Pi, dsh and Hermes**. Each native runtime still performs inference, tools and history management. Do not introduce an inference proxy, daemon, separate authentication application, shared native refresh authority, or a framework for arbitrary OAuth providers.

Writing Pi's credential file is a legitimate delivery mechanism, not an OAuth implementation. It does not itself establish correct login, exclusive refresh ownership, current-token adoption, or refusal of an old account. The earlier discussion unnecessarily combined these separate questions.

Choose one private central authentication Module, existing managed runtime locations, access-only projections and narrow native Adapters. Keep the existing per-recipient publication design rather than add a new shared-file protocol merely to remove a few writes. Native-read checks must be fail-closed; do not rely solely on a file watcher or cached native auth lookup.

## Scope, assumptions and assets

- One local owner and one active ChatGPT registration, with multiple separately saved registrations. Managed native processes are parts of the connected pshermes application, not general-purpose credential export.
- Protect refresh tokens, access tokens, ID tokens, verified registration identity, account-selection generation and canonical histories.
- Threats: concurrent cooperating processes, untrusted browser requests/callbacks, malformed files, stale caches, process crashes, refresh-response loss, provider errors and accidentally shadowing credentials.
- Owner-only files are not isolation from hostile code running as the same OS user. Native clients necessarily hold the access token in memory. No claim of immediate revocation of a token already sent or copied.
- Ordinary API-key projection/restart behavior under ADR-0033/0137 remains unchanged. The already approved OAuth-specific session/input renewal amendment supplies the narrow exception; do not generalize it into model-config hot reload.

## Evidence reviewed

| Area | Direct evidence | Conclusion |
| --- | --- | --- |
| Pi file consumption | Installed Pi 1.4/1.5 `dist/core/auth-storage.js`, `readLatestData` / `read`; fresh disposable-file assertions against both versions | Valid replacement is read. After malformed replacement, a read without an abort signal returns cached data; with a signal it rejects. This is a storage-level result, not proof every native call takes the unsafe branch. File publication alone is insufficient as the refusal oracle. |
| Pi SIWC/native integration | `fixtures/siwc-native-contract.mjs`, `siwc-node-loop.mjs`; native `openai` provider | Public Responses support works in the tested 1.4 fixture with access-only credentials. The tool-loop fixture already uses provider registration to preserve OAuth classification and prohibit native refresh. It is not a plain-auth.json-only acceptance test. |
| dsh credentials | Installed `dsh-llm-pi-ai/lib/index.js`, `resolveApiKey` and `credentialStoreFrom`; `fixtures/siwc-dsh-controller.mjs` | A named credential reference resolves through the native credentials service; it need not mean an environment variable. Actual Controller validation/admission and cold resume have separate passing fixture coverage. |
| Hermes credentials | Installed `hermes_cli/runtime_provider_custom.py`, `_resolve_named_custom_runtime`; `agent/command_token_source.py` | `key_cmd` is callable but caches credentials, including a default 900-second window without TTL. Its shell invocation and caching make it a poor sole generation/expiry enforcement mechanism. |
| Hermes wire and fallback | `fixtures/siwc-hermes-provider.py`; installed `agent/auxiliary_client.py`, `_api_key_profile_supplied_client` | An external provider is needed for the tested SIWC shaping/terminal-event behavior. A constructor exception can be swallowed into standard-client fallback; throwing there alone is not fail-closed admission. |
| Login identity | Installed Pi1.5 `pi-ai/dist/auth/oauth/openai-chatgpt.js`, same inspected module as 1.4 | Existing login starts dynamic registration and checks ID-token presence, not the full verified returning-identity contract. This is a login limitation, unrelated to whether Pi can read an access-token file. |
| Central publication | `fixtures/siwc-publication-{state,contract,native}.mjs`, corresponding tests | Two native processes contend, one rotation occurs, exact stored token tuple is verified, and storage/uncertainty/fencing/refusal faults are exercised. Actual Controller plus publication plus all three transports is not yet one qualified product composition. |
| Host lifecycle | `src/startup.js`, `runStartup` / `launch` | `--stopped` and Hermes discovery do not serialize repair against Host startup or prove orphan absence. |

Fresh regression run: **43/43 passed, zero skips**, using existing SIWC native (17), dsh Controller (5), and publication (21) tests, serially against the pinned Pi1.4/dsh/Hermes installations. Evidence: `.superpowers/sdd/2026-11-01-siwc-native-compatibility/optimization-audit-corrected.log`. The initial audit run used the wrong Pi CLI depth and timed out at 240 seconds; its preserved log is not passing evidence. The corrected run used `dist/bundle/cli.js` and completed in approximately 570 seconds. No fixture guards were weakened.

The separate Pi1.4/1.5 auth-file experiment used only temporary directories and synthetic strings: valid old read, valid replacement read, malformed replacement with cached read, malformed replacement with signal rejection. All assertions passed and temporary directories were removed. The reproducible script and output are `auth-storage-audit.mjs` and `auth-storage-audit.log` beside the regression log. This does **not** qualify Pi1.5 inference, startup or full application compatibility.

## Alternatives and selection

| Approach | Assessment |
| --- | --- |
| Copy complete OAuth records to all native auth stores | Reject. Native refreshers can rotate independent copies, disagree about logout and lose the newest refresh token. Cross-runtime native locking is not established. |
| Make standalone Pi the ongoing authority | Reject. Couples pshermes availability/identity to a separate application and does not supply its required returning-registration contract. Never adopt or delete standalone auth implicitly. |
| Access-only native files, with no admission/read guard | Reject as the complete design. Retain files as delivery, but cached credentials and input mutation before failure violate the required refusal semantics. |
| One central Module + protected access projections + native Adapters | **Select.** Reuses tested seams, preserves native execution and avoids native-source changes. Centralizes renewal and account rules rather than repeating them per Harness. |
| Local HTTP authentication daemon | Reject for this deployment. Adds endpoint authentication, availability, startup and upgrade problems without eliminating native cache/admission work. Existing Host plus stopped CLI can call the same Module. |
| Inference proxy rewriting all requests | Reject. Adds streamed-response/tool protocol ownership, retry and privacy complexity and conflicts with direct native inference intent. |
| Full OAuth implementation with handwritten crypto | Reject. A maintained OIDC implementation is a justified dependency, not a dependency for a few lines of JSON publication. |

## Selected Module and Interface

One central Module owns registration, verified login, refresh, protected commits and generation changes. Its small Interface is:

- `status()` returns redacted registration/active/hold/expiry metadata; never refreshes or infers.
- `login({registrationId?, expectedGeneration, signal})` performs new or returning browser authorization as an isolated pending attempt, validates it and commits only if still current. Cancellation cannot resurrect or replace a grant.
- `resolve({expectedGeneration, minimumValidityMs, signal})` serializes renewal if necessary, returns a committed access-only result to a trusted Adapter, or rejects before native input mutation.
- `logout({registrationId, expectedGeneration, signal})` blocks affected use, attempts documented revocation, clears tokens and preserves registration identity. Unconfirmed remote revocation is explicit.

Login for a saved registration also implements account selection; do not add another switch operation with its own rules. The store, permission writer, OIDC implementation, snapshot publisher and lock logic are private implementation details with internal test seams, not six public modules requiring every caller to coordinate them.

### Login and saved registrations

Select a maintained OIDC library (`openid-client` 6.x, exact supported version pinned during implementation) for code exchange, state/nonce/claims validation and explicit JWKS signature verification. Use its public-client `None()` authentication and `enableNonRepudiationChecks`; the latter is necessary because TLS-protected token responses do not imply default JWS verification. Do not depend on the unrelated `jose` found under the user's home directory.

Keep only the small SIWC-specific orchestration in pshermes: fixed OpenAI endpoints/discovery trust, own application name, stable host ID, callback-issued client ID and returning client binding. Validate callback state including error paths; reject duplicate/ambiguous parameters; on returning login reject a changed client ID. Reconstruct the issued-client configuration with signature validation still enabled. Pin issuer/audience/allowed asymmetric algorithms, verify expiry/nonce/subject and granted direct-use scope. Access tokens remain opaque; never invent account claims from them.

Bind a temporary `127.0.0.1` listener before opening the browser; fixed callback path, available port, identical redirect URI during one attempt. No permanent auth listener. Permit only one pending flow per installation, bound to the authenticated owner and generation, with the existing ten-minute upper limit. Fixed trusted HTTPS outbound destinations, bounded response bodies/timeouts, no arbitrary redirect following or token-bearing error output.

Retain separate records keyed by registration identity, not email. Preserve the previous active record until the new flow fully validates and commits. After switching, retain the old protected tokens as the owner selected, but neither refresh nor use them while inactive. Returning selection reauthorizes with its saved client ID; same-email registrations stay separate. Logout clears access/refresh/ID tokens but retains the client/identity mapping and host ID.

### Renewal, persistence and deadlines

- Refresh only at session start/resume and before user input, within the approved scope. No scheduled renewal of inactive registrations and no automatic native tool-loop refresh.
- Serialize the whole refresh transaction, not merely the final write. Persist an attempt marker before sending the rotating refresh token. Commit access/refresh/expiry/scopes together; preserve registration identity and distinguish refresh epoch from account generation.
- If the provider outcome or durable commit is unknown, mark/retain uncertainty and refuse. Never retry an old refresh token merely because a lock is old or a helper died. Temporary errors do not erase the saved registration.
- Publish only committed access data. An unsuccessful recipient write cannot roll back the committed central rotation or trigger another refresh. Repair that recipient's projection from the current committed tuple.
- Maintain existing file ACL/permission verification, same-directory staged write, file flush and atomic replacement. Keep exact tuple verification and race fences. Reject symlinks/reparse points for owned secret paths and verify expected directory ownership; do not claim this defeats hostile same-user races.
- Keep the planned 12-second total noninteractive resolve budget as a product requirement, including lock wait, network and publication. The 15-second fixture lock budget does not satisfy it. Do permission setup at installation/creation and avoid repeated heavyweight shell ACL work in the ordinary resolve path; timeout refuses, not stale fallback.
- Process-crash evidence is not power-loss durability. On an unverified/changed boot, do not infer safety from the absence of a pending marker: the marker itself might have been lost. Bind the authority to verified boot identity and require reauthorization after an unqualified machine-crash/reboot recovery; do not claim a portable JSON rename alone gives machine-crash transactional guarantees.
- Preserve provider `earliest_refresh_at` and expiry metadata; do not invent its units or ignore an instructed renewal delay. Respect a validated provider delay, or refuse admission if minimum validity cannot be met. Treat backwards wall-clock changes or invalid timing metadata as an error rather than extending access lifetime.

## Native delivery: smallest complete implementation

Snapshots contain only the authorized access token and expiry plus local generation/epoch binding, never refresh or ID tokens. Associate each projection with its installation/recipient and compare it to the admitted receipt. Remove managed credential shadows and scrub inherited provider secrets for that managed route; preserve unrelated providers. If the required native `openai` identity collides with an independently configured route, refuse that configuration rather than alias it or silently select another credential. Use managed private paths, not standalone Pi's auth.json or inherited shell environment. Readers must reject missing, malformed, expired, wrong-generation or uncommitted data. Freshness is about an adopted committed tuple, not silently requiring every in-flight request to use the globally newest epoch.

| Harness | Selected Adapter | What it must not do |
| --- | --- | --- |
| Pi | Managed provider extension preserving native `openai` identity and Responses transport; strict access-snapshot resolver, native OAuth login/refresh disabled for this managed route. Keep the normal auth file for unrelated providers. | No fake OAuth record with a dummy refresh token; no custom alias bypassing SIWC shaping; no reliance on AuthStorage's cached fallback. File-only projection is not worth deleting an already necessary guard/classification Adapter. |
| dsh | Existing fixed named credential-reference seam resolves the strict snapshot; narrow managed-controller admission calls central resolve before activation/input/history mutation. Require the strict credentials service and reference before readiness and refuse service loss, rather than falling back to launch-environment discovery. Delegate unrelated credential operations unchanged. | No replacement of the Agent Loop, no global credentials-service takeover that breaks unrelated providers, no refresh in metadata reads. |
| Hermes | Existing external Provider owns SIWC shaping and a local access-snapshot reader/callable used by its clients; preserve route/model/reasoning/history. Refresh centrally before admission, not from `key_cmd`. | No native source patch, no model-switch just to change a token, no shell command or long-lived static bearer as the generation guard. |

**Second check, not second refresher:** immediately before each native model request the Adapter checks authoritative local control state, generation/hold/expiry and obtains the adopted access credential. A snapshot must never validate itself merely because its generation agrees with an equally stale session. Maintain one protected, non-secret installation control record (active registration/generation, hold, owner identity and request reservations) separately from secret projections. Each request validates against that authoritative record; missing/unreadable/uncertain state refuses. Account changes first durably set a deny hold, then commit the new authority and projections; keep the hold through any partial failure and until explicit adoption. Clearing it is the final verified step, not a side effect of writing one recipient file. This protects cached clients and concurrent account changes without expanding renewal to every request. If a long internal tool loop outlives usable access, it stops honestly; it does not renew, replay the input, or switch billing. A user can subsequently submit a new input after central renewal.

Hermes's current fixture provider is not ready to copy into production unchanged. It must not expose a valid static bearer to a fallback constructor. Validate plugin registration before managed readiness; make every supported synchronous/asynchronous client path use the strict reader. Expected auth refusal must happen at request use, not by throwing from `create_client` where native fallback can swallow it. **Zero outgoing requests** is the failure oracle: a dummy bearer is not sufficient because an unauthenticated HTTP request can still leak conversation content. Disable unqualified paths before client selection, and prove setup failure, static-key override and alternate-endpoint cases cannot reach HTTP at all. Cover both `responses.create` and `responses.stream` terminal/error behavior, not only the exercised entry point. Validate the entire outgoing SIWC contract, not just the three fields removed by the fixture: current official limitations also prohibit fields such as `background`, `conversation`, `max_tool_calls`, `metadata`, `moderation`, `multi_agent`, `prompt`, `safety_identifier`, `top_logprobs`, `top_p`, `truncation` and `user`. A future native upgrade adding one must be rejected or deliberately translated before send. Require `store:false`, `stream:true`, full context and supported tool encoding; reject unsupported hosted tools rather than silently remove requested capabilities.

Disable unqualified autonomous/auxiliary SIWC calls by default (title generation, background tasks, alternate auxiliary clients); do not silently route them through another paid provider. Foreground compression/vision/tool-request paths needed by enabled features must either use the same verified reader/transport or make that feature unavailable with an explicit reason. Background activation requires consent **and** route coverage. This is a fail-closed feature policy, not an assertion that the current fixture already controls all those paths. Product readiness requires proving this policy, not simply setting an unverified flag.

## Host lifetime, admission and account changes

Select a **cooperative persistent installation ownership guard**, shared by startup, the actual Host and stopped repair CLI, not a new daemon. Use one canonical installation identity and refuse conflicting roots. Separate this lifetime ownership from the short refresh transaction lock.

1. Startup reserves ownership before preparation/publication; an actual Host startup plugin claims the same unguessable owner nonce before serving managed requests. Direct managed Host startup without a reservation must acquire the same guard or refuse.
2. Store boot identity, process-start identity and nonce, not PID alone. Keep the reservation through startup failure until cleanup of every registered consumer is confirmed. Never release just because the launcher exited.
3. Register managed consumer launches under the owner before they can infer. Each request guard validates actual owner liveness using OS boot identity and process creation identity as well as the stored nonce; a matching persistent record alone does not prove a living Host. Inaccessible/ambiguous liveness refuses. Local request guards reject lost owner/generation. The Host refuses new admissions on ownership loss. Already dispatched remote requests are not recalled or silently replayed.
4. Normal release occurs only after the actual Host and registered consumers are confirmed stopped and no admission/refresh transaction is active. Repair acquires the same exclusion and cannot race launch.
5. A crash leaves a durable blocked record. No TTL lock stealing or PID-only cleanup. For the initial implementation choose conservative recovery: explicit supported clean shutdown with verifiable consumer exit, or verified OS reboot into the guarded startup path. An unprovable same-boot orphan state remains unavailable; do not add a speculative process-killing recovery system.
6. Legacy cutover is a deliberate one-time stopped migration. A new marker cannot retroactively control old processes. Inventory affected managed roots/launch paths and verify absence before activation; if uncertain, use a clean reboot and guarded launch. Unmanaged standalone processes are neither forcibly killed nor represented as covered.

This chooses the recovery policy rather than leaving Host ownership as an unspecified possibility. The implementation must use platform-provided boot/process identity and prove its crash/race behavior. Failure to obtain that proof means refusal; no claim that `--stopped`, a free port or a PID file substitutes for it.

Use a short cross-process control-state transaction to serialize request reservations with account holds. A turn reserves admission before refresh/input mutation and releases after native completion; independently allowed auxiliary requests reserve before dispatch and retain the reservation through completion, including retries. Account replacement/logout atomically tests for zero reservations and installs its hold under that same transaction. A request reserved before the hold counts as busy; one arriving after it refuses. Never hold the control-state lock during a network stream or browser flow. Crashed/uncertain reservations are not silently aged out; the conservative stopped/reboot recovery rule applies. This defines the linearization point and closes the check-then-send race; a second independent read alone would not.

WebUI replacement/logout retains the approved provider-specific idle admission hold. Active work causes rejection, not a queued account switch. Commit changes the generation, invalidates old contexts and requires explicit safe adoption/restart; refresh changes only epoch. All managed entry points (normal input, followup, inference-producing commands, allowed auxiliary/background work) must cross the appropriate check. Unrelated providers remain usable.

## Browser/management authorization matrix

| Caller/action | Rule |
| --- | --- |
| Owner status/catalog | Redacted metadata only; no renewal/inference or native activation. Account catalog retrieval is an explicit provider operation, not a claim of entitlement. |
| Owner login/switch/logout | Existing owner authentication plus exact Origin/CSRF checks, no-store responses, bounded body, owner-bound flow and generation; never credential readback. |
| Non-owner/foreign origin | Deny management, flow polling, cancel and completion. A secret flow ID alone is not authorization. |
| Native runtime | Read only its managed access projection; no credential mutation or refresh ownership. |
| Stopped CLI | Same central Module and installation exclusion; no live-owner bypass or bearer-export command. |
| OAuth callback | Exact pending state, callback path, nonce/PKCE/verified issued-client identity; not authenticated by localhost alone. |

Privacy notice and distinct account labels precede product sign-in. Authorization URLs containing ID-token hints are sensitive and must not be logged. Remote revocation uses discovered trusted OpenAI endpoint with bounded backoff while the token remains available; local logout completes with an explicit unconfirmed-remote status when necessary.

## Concrete delivery and acceptance order

1. Central Module and its public-Interface tests: verified new/returning identity, hostile callbacks/JWTs, generation races, serialized refresh, exact durable tuples, uncertain outcomes, cancel/logout and redaction. Add the single OIDC dependency, not a generic provider framework.
2. Guarded startup/Host/CLI ownership with synthetic processes: concurrent start, repair/start race, launcher death, Host death, orphan, PID reuse, lost ownership, missing boot identity and legacy cutover. No native inference or owner configuration.
3. Wire the three existing native seams to real central resolution/access projections. Explicitly test central switch with an old recipient projection, missing control state, Host death with a surviving child, switch between check and dispatch, constructor failure with ambient/explicit keys, sync/async auxiliary retries and reboot with unresolved refresh uncertainty. Acceptance must cross actual Controller/Gateway/RPC with renewed credentials, canonical history, model/effort and exact outgoing context; deliberate stale/malformed snapshots must refuse before input mutation. Add all supported auxiliary/create/stream paths and provider-registration failure tests.
4. Re-run that composition on the installed intended versions, including Pi1.5, without changing installation markers or loosening version guards. The fresh auth-storage experiment alone is not version qualification.
5. Add the small account/login controls to the existing pshermes panel, then opt-in real provider verification and explicit owner rollout. Never substitute test success for provider entitlement or consent.

Stop acceptance on any failing row; do not ship a Pi-only shortcut or silently exclude Hermes/dsh while advertising all three. These are concrete implementation acceptance criteria, not unfinished architecture decisions or a request for more owner questionnaires.

## Sources

- [Official registration/sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), re-fetched for this audit.
- [Official accounts/sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions), re-fetched for this audit.
- [Token reference](https://developers.openai.com/siwc/token-sharing-open-source/token-reference) and [preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations), re-fetched for this audit.
- [OIDC signature checks](https://github.com/panva/openid-client/blob/v6.8.8/docs/functions/enableNonRepudiationChecks.md) and [public-client authentication](https://github.com/panva/openid-client/blob/v6.8.8/docs/functions/None.md), retrieved through Context7 in this session.
- [Remaining release requirements](2026-11-02-siwc-release-gates.md), [provider-flow research](2026-11-01-chatgpt-plan-supported-flow.md), [verification report](../verification/2026-10-31-codex-native-contract.md).
- Repository fixtures/source and installed-source symbol references in the evidence table above. Installed source is read-only evidence, not a vendored dependency or an instruction to patch it.

## Independent challenge and disposition

A background source audit produced seven concrete observations, but the harness reported the run failed because its agent profile requested unavailable tools (`fetch_content`, `get_search_content`, `source_check`). The saved artifact was recovered and read; this is **not an independent PASS or independently rerun tests**. The parent verified its cited local source and integrated the required corrections: authoritative invalidation distinct from recipient snapshots, zero-egress Hermes refusal, required dsh credential-service readiness, OS-backed owner-death detection and atomic hold/request reservations. The original artifact is retained in the session's `subagent-artifacts/outputs/e7c16188-fab0-45a0-8745-af23c846de90/research.md`.

Those corrections refine the chosen architecture rather than justify a proxy or another authentication server. Implementation tests must prove them; none is claimed to exist in the current fixtures merely because the proposal now specifies it.

## Final assessment

The central-auth concept is sound. The unnecessary complexity was treating credential acquisition, delivery and native execution as one redesign. Keep central renewal plus native delivery; add only the checks necessary to prevent stale-account use and loss of rotating credentials. The fresh experiments establish why **file writing alone is not the complete safety contract**, without claiming that file writing is wrong.

Design analysis is complete. Product composition, full Pi1.5 qualification, machine-crash behavior and real provider acceptance are explicitly not established by this audit. No owner secrets were read and no live auth, install change, push or deployment was performed.
