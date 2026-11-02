# Central authentication core — offline delivery

Date: 2026-11-02. Local source implementation on `test/codex-native-contracts`;
**not installed, signed in, pushed or deployed**.

## Delivered

`packages/pshermes-hermes-adapter/src/central-auth.js` provides
`createCentralAuth({directory})`, returning `status`, `login`, `resolve` and
`logout`. The filesystem store and SIWC provider remain private implementation
modules. No public CLI, browser route or native runtime calls this core yet.

- Own-app browser PKCE on a temporary IPv4 loopback listener; issued-client
  reuse; actual OIDC signature/JWKS, issuer, audience, nonce, expiry and subject
  checks through pinned `openid-client@6.8.8`.
- Separately saved verified registrations, one active registration, inactive
  token preservation, redacted status and access-only resolve results.
- A callback-issued registration is saved as **pending** before code exchange.
  Failed exchange does not replace the active account and does not lose the
  issued client ID; explicit selection of the pending registration retries the
  same client, without treating its unverified identity as an active account.
- Owner-only Windows ACLs / POSIX modes, staged file flush and atomic replacement,
  cross-process serialization, lock-ownership and stale-file fences, missing or
  malformed file refusal, and no stale-lock stealing.
- Durable refresh-attempt markers before provider calls, exact rotating tuple
  replacement and refusal after unknown provider outcomes or failed commit.
- Scope/expiry checks, identity-only sign-in without inference, backwards-clock
  refusal and different-boot reauthorization requirement.
- Logout durably removes local credentials first, retaining the revocation token
  only in operation-local memory for bounded remote attempts. Durable
  `unconfirmed` status survives a crash or unsuccessful revocation; repeated
  logout never invents a successful remote revocation. Identity-only records
  report `not-applicable`, not a fabricated revocation success.

## Calling contract

This is a trusted backend Module, not a bearer-export endpoint. `directory` is an
absolute dedicated directory whose parent already exists. Use an owner-local
`.pshermes-auth` directory (git-ignored), never a shared native auth file.
Existing unsafe permissions, links or unreadable state are rejected rather than
silently repaired/reset. Creating the store establishes stable host identity.

1. `status()` yields a redacted `generation`, `active`, state and registration
   list. Read the generation before a mutation; do not expose raw store contents.
2. `login({expectedGeneration, registrationId?, onAuthorization, signal?})`
   presents a sensitive authorization URL through the supplied trusted callback.
   The caller must not log/persist that URL: returning URLs may contain an ID-token
   hint. Omitting registrationId creates a new registration; selecting a saved
   (including pending) ID reuses it. No browser process is launched by the Module.
3. `resolve({expectedGeneration, minimumValidityMs?, signal?})` returns only
   access token, expiry, registration ID, generation and epoch. Default minimum
   validity is five minutes. It renews centrally if needed; native consumers must
   not refresh independently. Errors never return an old credential as fallback.
4. `logout({expectedGeneration, registrationId?, signal?})` defaults to the
   active registration and reports `confirmed`, `unconfirmed` or `not-applicable`
   remote revocation. Registration identity remains saved. A failed local commit
   is an error, never a successful logout claim.

Before wiring these methods to live callers, implement the planned Host/CLI
lifetime exclusion and account/input admission holds. A store transaction is
not a replacement for those protections. The core does not promise immediate
revocation of native cached/in-flight requests.

## Fresh verification

- **34 new tests passed**: store 5, central lifecycle 11, provider 18.
- Whole default regression: **368 passed / 449 total, 81 skipped, zero failures**.
  Serial run with isolated actual Pi1.4 selection and explicit installed
  dsh/Hermes paths; no changes to the owner's Pi1.5 marker or installation.
- Real RSA-signed test ID tokens, fake OpenAI fetch transport, real ephemeral
  loopback callback and actual filesystem/ACL operations. No OpenAI login,
  token exchange, revocation or inference was performed.
- Two **separate processes** invoke the actual central Module: exactly one
  refresh call, matching renewed access credentials, and the exact persisted
  access/refresh/expiry/scopes tuple.
- Negative cases cover state, issuer, audience, nonce, expiry, signature,
  returned client/subject, duplicate callback parameters, malformed/oversized
  token responses, unsafe ACLs, linked directories, missing/corrupt files,
  foreign file writes, lost locks, late login after logout, cancellation,
  unknown refresh, failed rotation write and repeated logout.
- Package dry-run and npm audit run; audit reported **zero vulnerabilities**.
  Changed JS parses through Node and runs in the above suites. LSP probes
  returned no findings but all six JS results were **inconclusive**, not clean.

Evidence is under `.superpowers/sdd/2026-11-02-central-auth-core/`:
`core-green.log`, `review-red.log`, `review-green.log`,
`final-regression.log`, `package.json`, and `progress.md`.

## Independent review and correction pass

A fresh reviewer identified three P1 correctness defects:

1. Read-only lock results could escape after nonce loss.
2. Remote revocation could exhaust the deadline before local token clearing.
3. Repeated unsuccessful logout could falsely report remote success.

All three received failing regression controls and a parent-led fix pass.
Successful lock results now fence before returning; logout persists removal and
its conservative outcome before network work; repeated calls retain that outcome.
The requested P2 validation coverage was also added, including actual central
state preservation for hostile callbacks/responses. The final full suite above
ran after corrections. There was no second independent re-review.

## Provider-reference reconciliation

Further first-party source inspection resolved the earlier numeric timestamp
restriction: OpenAI's DevKit `packages/local/src/index.ts` explicitly multiplies
numeric `earliestRefreshAt` by 1000. The implementation now accepts UNIX seconds
and RFC3339 timestamps, rejects malformed timing values, and enforces the saved
renewal delay. It also retains unchanged scopes when refresh omits `scope`, as
OpenAI's `oauth.ts` does. The earlier RFC3339-only provisional ruling is superseded.

Sources:

- <https://github.com/openai/sign-in-with-chatgpt-devkit/blob/main/packages/local/src/index.ts>
- <https://github.com/openai/sign-in-with-chatgpt-devkit/blob/main/packages/local/src/oauth.ts>
- <https://developers.openai.com/siwc/token-sharing-open-source/sign-in>
- <https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions>

No DevKit source was vendored. Its public Interface owns inference rather than
exposing the central access-only resolver needed here, and its noncommercial
license is not silently incorporated into this MIT repository. The selected
standard OIDC dependency remains the smaller fitting integration.

## Explicit limits

No Host lifetime guard, auth CLI/WebUI, Pi/dsh/Hermes product connection, real
provider acceptance or owner rollout is delivered by this core. Historical
native contract probes are separate evidence. POSIX permission branches were not
executed on this Windows machine. File fsync/atomic rename is not a power-loss
transaction guarantee; unknown ownership, uncertain refresh and boot changes
refuse instead of replaying. A crash-held lock requires explicit verified
recovery; this core intentionally has no unsafe unlock command. Same-user
hostile processes remain outside the filesystem protection model.
