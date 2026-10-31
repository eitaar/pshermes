# Codex native contract gate — BLOCKED

Date: 2026-10-31. Worktree `pshermes-codex-contracts`, branch
`test/codex-native-contracts`, base `a4e4823` plus approved planning docs
`af49582`. Owner authorized Native inline execution; real authentication,
inference, deployment and architecture changes remain separately gated.

**Gate 1 is not satisfied. Do not execute Tasks 2–4 or claim OAuth delivery.**
This report freezes observed candidate interfaces, not production adapters.

## Execution and safety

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
- Final enabled gate: **5 total, 2 pass, 3 fail, 0 skip; exit 1**.
- Installed-native baseline suite, with this opt-in disabled: **345 total,
  330 pass, 0 fail, 15 skip**. The skips include all five blocked contract cases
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
| Hermes callable/account headers | Native leaf modules parse fixture JWT account headers and renew cached helper output after TTL | PARTIAL, full client builder not exercised |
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

`CommandTokenSource.cache_identity` does not mint. First access mints one bearer;
changing helper output/account immediately still returns the old bearer. After
simulated expiry it invokes the helper again. Account headers parse correctly.
No app-server or other child process is launched. The complete native builder,
callable re-resolution plus account-header renewal, and provider-scoped turn
admission remain unverified. The enabled test deliberately fails rather than
promoting leaf checks to full transport evidence.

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

Stop here. Do not write a credential store/auth CLI or production projections to
work around a red gate. Resolve native metadata/admission/client-builder contracts,
provider registration evidence and stopped-owner design first, then repeat every
enabled case. No Pi-only delivery, copied grant, API-key substitution or alternate
Agent Loop was silently selected. The independently corrected manual-Hermes branch
can be reviewed/delivered without claiming Codex completion.
