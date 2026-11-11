# SIWC: comparison with two dsh subscription implementations

## Scope and result

Read-only source research requested by the owner. No product/native source, authentication, live preview, history or uncertain request was changed. Neither reference package was installed or executed; no test suite or live request was run.

References are pinned to the HEADs retrieved during this investigation:

- [teilomillet/dsh-openai-subscription at 9fb44f17330c3718d6d729879ac6bb179473799f](https://github.com/teilomillet/dsh-openai-subscription/tree/9fb44f17330c3718d6d729879ac6bb179473799f).
- [WSL043/dsh-codex-subscription at cd0c82e7b3190316224a742d324e1a8698e48705](https://github.com/WSL043/dsh-codex-subscription/tree/cd0c82e7b3190316224a742d324e1a8698e48705).

Local comparison used the **dirty working files**, not just HEAD `573bd97`, in sibling worktree `../pshermes-codex-contracts`, plus its pinned dsh installation. This note does not certify those uncommitted changes or amend an architecture decision.

**Recommendation:** use the first repository as a same-protocol reference and the second as a native-adapter/lifecycle reference. Keep the existing native conversion and central refresh authority. Follow-up recovered an already completed diagnostic-sink reproduction and artifact-only restricted exporter; the reproduction passed again without source changes. Review that existing remedy rather than duplicate it, then compare stream parsing with synthetic fixtures. See [fresh recheck and retained artifacts](../verification/2026-11-08-dsh-diagnostic-recheck.md). Neither repository establishes the cause of the retained live dsh failure.

## 1. The transports are not interchangeable

| Reference | Observed implementation | Useful scope | Limits |
|---|---|---|---|
| dsh-openai-subscription | Dynamic SIWC client registration; public `https://api.openai.com/v1/responses`; custom `LlmAdapter` | SIWC body restrictions, tool/history correlation, terminal SSE handling, safe error classification | README/package target macOS and dsh `0.2.1-alpha.1`; text/function tools only; buffers output until completed; noncommercial license |
| dsh-codex-subscription | Native `openaiCodexProvider`, `PiAiAdapter`, Codex connection manager with default `https://chatgpt.com/backend-api` | Reuse of dsh/Pi public adapter seams; access-token bridge; request-stage/network diagnostics; cleanup | Codex route is not proof of official SIWC compatibility; retry/fallback/account ownership policies differ; broad feature set is not needed here |

Source evidence:

- [First README](https://github.com/teilomillet/dsh-openai-subscription/blob/9fb44f17330c3718d6d729879ac6bb179473799f/README.md), [OAuth implementation](https://github.com/teilomillet/dsh-openai-subscription/blob/9fb44f17330c3718d6d729879ac6bb179473799f/vendor/siwc-local/src/oauth.ts), [public Responses transport](https://github.com/teilomillet/dsh-openai-subscription/blob/9fb44f17330c3718d6d729879ac6bb179473799f/vendor/siwc-local/src/responses.ts).
- [Second provider bridge](https://github.com/WSL043/dsh-codex-subscription/blob/cd0c82e7b3190316224a742d324e1a8698e48705/src/pi-ai-runtime.js), [native adapter registration](https://github.com/WSL043/dsh-codex-subscription/blob/cd0c82e7b3190316224a742d324e1a8698e48705/src/index.js), [connection manager](https://github.com/WSL043/dsh-codex-subscription/blob/cd0c82e7b3190316224a742d324e1a8698e48705/src/subscription-connection.js).
- [Official SIWC models/inference documentation](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference), fetched during this investigation, explicitly requires public Responses rather than backend-api, `store:false`, `stream:true`, and terminal `response.completed` for success.

Context7 resolution returned unrelated third-party login SDKs, not an authoritative SIWC match. They were not used as documentation substitutes.

## 2. Preserve native conversion: do not infer a body defect from maxTokens

The first reference constructs a small allowlisted request in `provider/wire.mjs`: input, optional instructions, namespaced functions, reasoning effort, encrypted reasoning inclusion and privacy/stream flags. Its tests explicitly reject leakage of temperature, top_p, max_output_tokens and metadata. It preserves tool call IDs and only reuses native replay output when provider/model/content still match.

Sources: [wire implementation](https://github.com/teilomillet/dsh-openai-subscription/blob/9fb44f17330c3718d6d729879ac6bb179473799f/provider/wire.mjs), [wire tests](https://github.com/teilomillet/dsh-openai-subscription/blob/9fb44f17330c3718d6d729879ac6bb179473799f/provider/test/wire.test.mjs).

Local `packages/pshermes-hermes-adapter/src/dsh-auth.js` changes admission, auth headers and terminal observation, not the native body. However, the pinned dsh `@earendil-works/pi-ai/dist/api/openai-responses.js` already recognizes a non-`sk-` token on the public OpenAI route as SIWC (`isChatGPTSignIn`, lines 26–31). `buildParams` (approximately lines 255–275) omits max_output_tokens, temperature and unsupported cache fields for that case. Pinned `@deepseek-ai/dsh-llm-pi-ai/lib/index.js` delegates conversion and streaming to this provider (approximately lines 1953–1990).

Therefore native history's `maxTokens:128000` is **not evidence that max_output_tokens reached HTTP**. Replacing this working conversion with a second handwritten mapper is not justified by the comparison. A future bounded dummy test should check actual wire fields with Default effort as well as explicit effort, preserving the same tools, history and route. A difference alone is not a live root cause.

## 3. Highest priority: make safe failure diagnostics observable

The second reference explicitly distinguishes preparation, payload construction, dispatch and streaming in `pi-ai-runtime.js`. Its [transport-failure.js](https://github.com/WSL043/dsh-codex-subscription/blob/cd0c82e7b3190316224a742d324e1a8698e48705/src/transport-failure.js) traverses a bounded error cause chain to retain only allowlisted network codes.

The current local adapter already collects phase, HTTP status, transport/quota code and terminal observation. The retained diagnosis found that dsh emits them only through `logger.warn`; the ordinary pinned Cordis buffer filters warn at its default level, and no persistent turn-time sink was identified. Consequently the generic `auth/request-failed` is not evidence of an OAuth rejection. The original status/code cannot be recovered from the retained log.

The preceding report is:

`C:/Users/eitab/.pi/agent/sessions/--C--Users-eitab-Documents-js-pshermes--/subagent-artifacts/outputs/6722deac-df9b-4bb3-8a87-415286e9d32a/pr22-dsh-live-failure-diagnosis.md`

The initial candidate below was subsequently found in retained artifacts and rerun successfully; it is no longer pending reproduction (see the recheck above): a disposable process using real pinned Cordis, fake authority and synthetic SSE, comparing the default logger sink with a level-2 collector. Require the same redacted outward error and uncertain settlement in both cases, and exact allowlisted diagnostics only in the accepting sink. This proves the missing-sink issue without attempting to recreate or resend the live request. Do not wholesale copy a reference logger's raw Error/stack handling into pshermes.

## 4. Compare SSE edge cases before relaxing validation

The first reference's `vendor/siwc-local/src/responses.ts`:

- accepts a missing Content-Type, but rejects an explicitly incompatible one;
- parses LF, CRLF and bare CR, including split CRLF;
- dispatches a final buffered event at EOF;
- requires a structurally valid completed event rather than treating EOF as success.

Its `provider/wire.mjs` also reconstructs an empty completed snapshot only from ordered, finalized `response.output_item.done` items, checking item identity and completeness. Its adapter intentionally buffers deltas until terminal validation; that behavior must **not** silently replace pshermes's native incremental UI streaming.

Local `dsh-auth.js:observeResponse` currently requires an SSE Content-Type, splits on LF/CRLF blank lines and does not dispatch a trailing unterminated block at EOF. These are concrete source differences, **not proof that the live response had any of those shapes**. The previous failure preserved no matching header/status/body evidence.

Candidate tests: valid completed SSE with/without Content-Type; split CRLF/bare CR; final event at EOF; truncated JSON; unfinished output; top-level quota error without terminal completion. Maintain size bounds, original-byte forwarding, native consumer compatibility and uncertainty on missing terminal evidence. Do not accept malformed streams or clear uncertainty merely to match a permissive reference.

## 5. Keep one credential authority and conservative recovery

The second reference bridges already-resolved access credentials into the native provider's request-local API-key resolver. Its `DshOAuthCredentialStore` adapts the dsh credential service and serializes operations inside the store instance; optional vault behavior is outside this bounded review. That is useful as a public-seam example, not proof of cross-process refresh coordination.

Source: [credential store](https://github.com/WSL043/dsh-codex-subscription/blob/cd0c82e7b3190316224a742d324e1a8698e48705/src/credential-store.js), provider bridge and adapter registration above.

pshermes's approved contract is different: one central refresh authority, access-only runtime distribution, per-request admission, durable uncertainty, no automatic resend or billing fallback. Keep that boundary. Do not add a separate dsh login/refresh store, switch to Codex backend-api, adopt WebSocket/SSE recovery, or activate model-access probes during this research. Existing `createManagedSiwcProvider` already provides the access-only/native-conversion pattern for Pi.

## 6. Licensing and adoption boundary

The first project's [LICENSE](https://github.com/teilomillet/dsh-openai-subscription/blob/9fb44f17330c3718d6d729879ac6bb179473799f/LICENSE) is the Sign-in with ChatGPT DevKit Noncommercial License, not MIT. Its README applies that license to the package and modified DevKit. Treat direct copying or vendoring as a separate licensing decision, not an ordinary dependency addition. The second package declares MIT in [package.json](https://github.com/WSL043/dsh-codex-subscription/blob/cd0c82e7b3190316224a742d324e1a8698e48705/package.json); that does not grant service access or change OpenAI's route requirements.

This research imports no code. It proposes focused offline evidence, not a custom provider rewrite or a change to the approved authentication architecture.

## Verification limits

- Compared pinned remote source and current local source; did not trust README feature claims as live acceptance.
- Read the retained failure diagnosis and actual pinned native SIWC shaping.
- No dependency installation, test execution, fresh live process inspection, authentication, inference, recovery or product source edits.
- The retained dsh request's remote outcome and original cause remain unknown. Hermes/reverse-switching acceptance remains incomplete according to the preceding live matrix.
