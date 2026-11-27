# ADR-0141 — The managed ChatGPT route is a native Hermes provider

Status: superseded by [ADR-0147](0147-retire-native-model-distribution-and-the-direct-siwc-bridge.md)
(2026-11-27). Accepted 2026-11-12, and it superseded the provider-plugin design described in the
removed `hermes-siwc-provider.py`.

ADR-0147 deleted the direct SIWC bridge, so Hermes no longer receives a per-request token through
a native `key_cmd` or a dedicated managed home: it reaches the Local Provider through its loopback
row and the shared inference key. The decision below is kept as the record of why that route
existed and what it replaced.

## Context

pshermes has to hand Hermes a ChatGPT access token without writing it to disk, and without
letting Hermes spend the subscription on auxiliary work such as title generation or compression.

The previous design installed a provider plugin into a second, dedicated Hermes home
(`<config>/generated/hermes-chatgpt`): the plugin registered `PlanProfile` for `custom:openai`,
pointed it at a `pshermes-siwc://openai:managed` sentinel, spawned a Node helper per request and
rewrote the auth headers. That design worked, but it owned a lot of surface:

- a second Hermes data root, which needed `hermes pm repair` before it could serve at all;
- a manifest guarding the projected files, which fought Hermes rewriting its own `config.yaml`;
- a hard rule keeping ChatGPT entries out of the user's native config, because the sentinel is
  meaningless when dsh is not running;
- a dependency on Hermes internals (`register_provider`, `PlanProfile`, request hooks) that a
  Hermes update can break silently.

## Decision

Configure the managed route as an ordinary Hermes provider with `key_cmd`.

- `providers.openai` in the user's own `config.yaml`: `base_url: https://api.openai.com/v1`,
  `api_mode: codex_responses`, empty `key_env`/`api_key`, and `key_cmd` pointing at
  `hermes-auth-helper.mjs` with the configuration directory as its argument.
- The helper prints `{"access_token": …, "expires_in": …}`, with the expiry capped at 300 s so a
  revoked registration is noticed on the next turn rather than an hour later.
- `model.default` and the user's other providers are left untouched; a managed session pins its
  model through the route instead.

The route must stay `api.openai.com/v1`. `https://chatgpt.com/backend-api/codex` rejects the
managed token with `401 rejected_by_access_enforcement / no_matching_rule`, so Hermes' native
`openai-codex` shortcut is not available here.

## Consequences

- No provider plugin, no sentinel, no second Hermes home, no `hermes pm repair`, no managed-file
  manifest, and no rule excluding ChatGPT entries from the native config.
- The token reaches Hermes' process memory once per `key_cmd` invocation; pshermes no longer
  re-resolves it per request, and the helper's refusal is what refuses a turn.
- Auxiliary tasks and compression follow the user's own Hermes settings instead of being forced
  off. Operators who want them off set that in their Hermes config.
- A pshermes-provided provider row writes into the user's config, so an uninstall leaves that row
  behind until it is removed.
- An unqualified Hermes session pins the registry default, because the native config's
  `model.default` is the user's and must not be rewritten by pshermes.
- Conversations recorded in the deleted projected home are not migrated: this design change ships
  before any release, so no installation outside development previews holds them.
