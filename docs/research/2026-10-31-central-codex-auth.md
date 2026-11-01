# Central Codex authentication: primary-source research

Date: 2026-10-31. Status: research, not implementation evidence. The owner subsequently approved the central OAuth design for implementation planning. [Tracker #20](https://github.com/eitaar/pshermes/issues/20) remains `needs-info` for native/provider feasibility, not missing design approval.

## Scope and method

The owner wants pshermes to log in to OpenAI Codex itself, own authentication centrally like API keys, and distribute the Codex **models/provider**, not add a Codex CLI Harness. Existing Pi, Hermes and dsh keep their own inference and Agent Loops. Standalone Pi authentication must not be copied or changed by this new direction. Manual Hermes model/reasoning controls are a related but separately testable correction.

This report inspects pshermes `a4e4823461edb081ad8a09e9239845645a74cb57`, installed native source/types and official documentation. No OAuth login, token refresh, provider inference, native configuration publication or owner-profile restart was performed. A static Pi catalog probe explicitly replaced `fetch` with a throwing function before importing the provider. It read no credential files.

A background researcher was started, but its async status file became unreadable with NUL bytes. Status and stop both failed; completion and termination are **unconfirmed**. Under renewed owner authorization this report continues in the original checkout, not that researcher's worktree. Its independent output is not relied upon.

## Provider-contract follow-up — 2026-11-01

[New primary-source research](2026-11-01-chatgpt-plan-supported-flow.md) identifies
OpenAI's documented OSS Sign in with ChatGPT registration and public Responses
API path. It supersedes the inference below that no third-party registration
path was established, but does **not** approve reuse of Pi/Codex's fixed client
ID or the previously tested backend-api endpoint. The owner approved the
[SIWC candidate amendment](../superpowers/specs/2026-10-31-central-codex-auth-design.md#approved-supported-flow-amendment--2026-11-01)
for design and dummy verification. Fresh native wire contracts remain required
before production auth work. Retain the older source observations as historical.

## Conclusions (original research)

1. A pshermes-owned login and central refresh authority are technically plausible using the installed Pi 1.4.0 OAuth implementation; there is no need to implement OAuth cryptography or replace native inference.
2. A central `.env` access-token snapshot is not enough. OAuth has expiry, refresh, grant replacement and logout semantics. Refresh credentials must have one canonical store and serialized updates.
3. The three native consumers have different credential Seams. Identical native configuration cannot be assumed.
4. A copied refresh token in several native stores is unsafe. Hermes source explicitly warns about refresh-token reuse and family revocation; RFC 9700 recommends refresh-token replay detection/rotation for public clients.
5. Public source and an MIT-licensed client implementation do **not** establish an OpenAI support commitment or permission to reuse a particular OAuth client registration in another product. That remains a provider-contract/release gate, not a proven official third-party API.
6. Actual successful pshermes login, safe refresh and usable model entitlements remain untested. Static catalogs and schema acceptance prove neither authorization nor inference availability.

## Sources and what they establish

### OpenAI documentation

- [Authentication](https://developers.openai.com/codex/auth): ChatGPT subscription login differs from API-key billing; cached authentication is sensitive; Codex refreshes tokens during use. The page documents OpenAI's own product surfaces, not a general third-party client-registration contract.
- [Headless authentication](https://developers.openai.com/codex/auth#sign-in-on-a-headless-device): consult the currently published page and provider implementation together; device-code availability and organization policy must not be assumed. The fetched current page did not establish unrestricted third-party device-code access.
- [Codex source](https://github.com/openai/codex): a first-party implementation reference, not an instruction to install its Agent Loop in pshermes.

### OAuth standards

- [RFC 8252 §§4, 7.3, 8](https://www.rfc-editor.org/rfc/rfc8252.html): native applications use an external browser; public native clients use PKCE; loopback redirects still require careful registration and callback handling. Do not collect OpenAI passwords or embed its login page.
- [RFC 9700 §§2.1, 2.2.2, 4.14](https://www.rfc-editor.org/rfc/rfc9700.html): PKCE/CSRF protections and refresh-token replay protection. Rotation can make reuse of an old refresh token destructive.
- [RFC 8628](https://www.rfc-editor.org/rfc/rfc8628.html): standard device-flow polling semantics. OpenAI's observed endpoints are implementation-specific; do not invent RFC endpoint names or assume full wire-level conformance.

### Pi 1.4.0: reusable implementation and interfaces

Tag `v1.4.0` was resolved through GitHub to commit `4a080252f06caf63a525d7873c5d94d3c23887e0`.

- [`auth/types.ts`](https://github.com/earendil-works/pi/blob/4a080252f06caf63a525d7873c5d94d3c23887e0/packages/ai/src/auth/types.ts): `OAuthAuth.login(interaction, options)`, `refresh(credential, signal)`, `toAuth(credential)`; application-owned `CredentialStore`; `modify` is serialized read-modify-write. `LoginOptions` includes `agentName` and `getDeviceId`; these do not amount to a newly registered OAuth client.
- [`auth/oauth/openai-codex.ts`](https://github.com/earendil-works/pi/blob/4a080252f06caf63a525d7873c5d94d3c23887e0/packages/ai/src/auth/oauth/openai-codex.ts): installed implementation supports browser authorization-code/PKCE and device-code paths, uses a fixed client registration and `http://localhost:1455/auth/callback`, and extracts account identity from the access token. Reuse that implementation behind a version gate; do not change its client ID or redirect URI speculatively.
- [`auth/resolve.ts`](https://github.com/earendil-works/pi/blob/4a080252f06caf63a525d7873c5d94d3c23887e0/packages/ai/src/auth/resolve.ts): request authentication is resolved through stored credentials; OAuth refresh is executed inside the store's `modify`. Persistence failure must not be presented as success.
- [`providers/openai-codex.ts`](https://github.com/earendil-works/pi/blob/4a080252f06caf63a525d7873c5d94d3c23887e0/packages/ai/src/providers/openai-codex.ts): exports `openaiCodexProvider()`, native `openai-codex-responses`, and a static model catalog. Its display name includes “legacy”; do not silently rename canonical identities or substitute another provider during this slice.
- [`core/extensions/types.ts`](https://github.com/earendil-works/pi/blob/4a080252f06caf63a525d7873c5d94d3c23887e0/packages/coding-agent/src/core/extensions/types.ts): `registerProvider(provider: Provider)` is a native extension Interface. A managed-only provider Adapter can retain the native transport/models while delegating credential resolution to pshermes. Check native subscription/auth-status reporting too: an injected bearer using the `apiKey` Interface does not change subscription billing, but may change native status metadata.
- [`core/resolve-config-value.ts`](https://github.com/earendil-works/pi/blob/4a080252f06caf63a525d7873c5d94d3c23887e0/packages/coding-agent/src/core/resolve-config-value.ts): `!command` output is cached for process lifetime. It is **not** a per-request OAuth refresh Interface.
- [`core/auth-storage.ts`](https://github.com/earendil-works/pi/blob/4a080252f06caf63a525d7873c5d94d3c23887e0/packages/coding-agent/src/core/auth-storage.ts): file locking exists, but the native backend uses direct writes, and higher-level storage has best-effort semantics. Do not claim it already supplies pshermes' crash-safe, atomic secret publication contract. Reuse a tested lock implementation, not its entire persistence behavior blindly.

The installed `@earendil-works/pi-ai` package is 1.4.0 in both Pi and dsh. Its exports are import-only: `createRequire(...).resolve('@earendil-works/pi-ai')` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`. Existing `hostModule()` cannot be assumed to load it. Use a verified ESM dependency or the already pinned Pi installation resolver; keep Cordis instances resolved from the Host.

### dsh 0.2.1-rc.3: credential references and native catalog reuse

Primary installed artifacts:

- `@deepseek-ai/dsh-credentials/lib/types/index.d.ts`: `CredentialProvider.resolve(ref)` is per operation; `describe` is metadata-only; record reads/writes have separate Interfaces. This is a real native credential Seam, not a reason to replace the Agent Loop.
- `@deepseek-ai/dsh-llm-pi-ai/lib/index.js`: `resolveApiKey` obtains `ctx.credentials.resolve(ref)?.value` for a configured reference. `PiAiAdapter` receives the resulting access token as a per-call override.
- The same source's `routeAuth` adds API-key-style access-token injection when an OAuth-only native catalog provider has an explicit credential reference.
- `buildProvider` reuses a built-in catalog provider only when the profile does **not** explicitly override `api`. Its hand-declared protocol table excludes `openai-codex-responses`. Therefore simply appending that string to today's generic generated dsh provider is wrong: preserve the native `openai-codex` catalog route and omit that override.
- `lib/types/adapter.d.ts` documents native call snapshotting and auth injection. A reference wrapper is smaller than a second LLM Adapter, but its `resolveApiKey` hook is also used by `listModels`. A wrapper that refreshes on every reference resolution cannot prove metadata-only catalog behavior. Distinguishing availability checks from request-time refresh is an explicit contract-test gate; the separate native record/auth injection Seam may be needed instead.

The guessed GitHub tag `v0.2.1-rc.3` returned 404. These observations are pinned to installed artifacts, not to an invented upstream tag. A native contract test must verify the bridge and provider composition before implementation is called ready.

### Hermes: independent native transport and cached command credentials

Installed Hermes source is clean at `d923a5eb487a17c0a68801bba9ef0f56c81040a8`.

- [`hermes_cli/auth_codex.py`](https://github.com/NousResearch/hermes-agent/blob/d923a5eb487a17c0a68801bba9ef0f56c81040a8/hermes_cli/auth_codex.py): native token refresh/storage; explicit warnings about cross-store refresh-token rotation and reuse. Do not clone Pi's grant into this store.
- [`hermes_cli/runtime_provider_custom.py`](https://github.com/NousResearch/hermes-agent/blob/d923a5eb487a17c0a68801bba9ef0f56c81040a8/hermes_cli/runtime_provider_custom.py): a generated named custom provider can use `key_cmd`; its callable credential takes precedence over static fields except an explicit recovery override.
- [`agent/command_token_source.py`](https://github.com/NousResearch/hermes-agent/blob/d923a5eb487a17c0a68801bba9ef0f56c81040a8/agent/command_token_source.py): accepts a bare token or JSON `access_token` plus expiry metadata; subprocess timeout is 15 seconds; unknown TTL is cached for 900 seconds, known TTL is cached with 60 seconds of leeway and at least five seconds. Native caching prevents promising instantaneous logout from a credential-helper change alone.
- [`hermes_cli/runtime_provider.py`](https://github.com/NousResearch/hermes-agent/blob/d923a5eb487a17c0a68801bba9ef0f56c81040a8/hermes_cli/runtime_provider.py): `codex_responses` is distinct from opt-in `codex_app_server`. The latter launches another Agent Loop and is excluded here.
- [`agent/codex_headers.py`](https://github.com/NousResearch/hermes-agent/blob/d923a5eb487a17c0a68801bba9ef0f56c81040a8/agent/codex_headers.py): native account-header derivation exists. Custom-provider routing plus callable keys still needs an exact non-inference transport test, including account headers and correct backend URL.
- [Hermes provider docs](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/integrations/providers.md) and [credentialed plugin requests](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/developer-guide/plugins/index.md): corroborate why consumers must not independently refresh a copied grant. They are not a request to use Hermes as pshermes' authentication authority.

## Current pshermes limitations

At [merged main a4e4823](https://github.com/eitaar/pshermes/commit/a4e4823461edb081ad8a09e9239845645a74cb57):

- `model-registry.js` requires adjacent `.env`/`apiKeyEnv`; its protocol table has only completions, responses and Anthropic messages.
- `model-configuration.js` rejects native credential shadows and projects only API-key references. OAuth needs an explicit schema branch, not a disguised API key.
- `startup.js` is the current `pshermes` bin. Login/status/logout dispatch must run before normal startup validation, otherwise a missing first grant prevents the repair command itself.
- `client.js` adapts manual Pi and model-driven views; manual Hermes is excluded and its stock model slot is hidden. `index.js` builds a Pi eligibility table but not the corresponding Hermes table. `conversations.js` publishes selectable models only for Pi and accepts a selected model only there.
- Route provider names are native; Hermes' `custom:` syntax must not become a second public provider group when adding manual-Hermes catalogs.
- ADR-0137 is startup-only in delivered Phase 1. General Active/Pending/drift/recovery and the dashboard editor are not implemented. A small auth panel is a new requested extension, not proof of all Phase 3.

PR #19 is merged and issue #18 is closed. Its final independent review and deployment occurred after the STATUS document's older preview checkpoint. [Final gate](https://github.com/eitaar/pshermes/pull/19#issuecomment-6545374782) and [owner-authorized rollout](https://github.com/eitaar/pshermes/pull/19#issuecomment-6545669650) supersede those current-status claims. Historical counts remain historical, not fresh tests here.

## Offline catalog observation

`openaiCodexProvider().getModels()` returned seven models without network or auth:

- `gpt-5.6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`
- `gpt-6-astra`, `gpt-6-luna`, `gpt-6-sol`
- `gpt-6.1-sol`

The last model declares context 500000 / max output 128000 and explicitly maps `off` to null. Do not force an Off choice or infer all models share its capabilities. Import reviewed declarations into the central registry once; do not make a live remote catalog a second authority. These names are installed-library observations, **not** a promise the signed-in account can use them.

## Artifact audit hashes (SHA-256)

| Installed artifact | SHA-256 |
| --- | --- |
| Pi AI 1.4.0 `dist/auth/oauth/openai-codex.js` | `0b94a219ddb5982f0ee543ef03138ed0254ce6ee0a57c9d89d39c242e2eaf6f6` |
| Pi AI 1.4.0 `dist/auth/resolve.js` | `3fcec09018831324d9c7fb02f4aea707e8a9e4fec5a2bdf1b3d84d716fd3091e` |
| dsh llm-pi-ai rc.3 `lib/index.js` | `99b5c20830a52f69641df8a18a39206079b0c725201958cce2c4a934f1d4f7cd` |
| Hermes `agent/command_token_source.py` | `09c9585755c6a5f082035240d886923130e0b07fb4a4a3619c9590e640f35da6` |

## Remaining feasibility gates

1. Establish the acceptable OAuth client-registration/use contract; do not advertise OpenAI certification from community source alone.
2. A separately authorized interactive login must establish an independent pshermes grant. Do not import Pi's grant as a hidden fallback.
3. Prove dsh catalog reuse plus a dynamic central reference, Pi native-provider override, and Hermes custom Codex transport/account headers with fake credentials and intercepted outbound calls before any real inference.
4. Test refresh concurrency, ambiguous network outcomes, persistence failure and logout against native caches. No success claim from schema checks alone.

See [the approved-for-planning design](../superpowers/specs/2026-10-31-central-codex-auth-design.md) and its linked implementation plans. Execution approval and the specified contract gates are required before product implementation; real login and deployment remain separately authorized.
