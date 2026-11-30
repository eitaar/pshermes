---
status: accepted
---

# ADR-0144: Online account operations through the management surface

Amended by [ADR-0147](0147-retire-native-model-distribution-and-the-direct-siwc-bridge.md):
the fourth condition below — affected sessions held at the next admission until re-bound — no
longer exists, because admissions and holds were removed with the apply state machine. A
signed-out account now surfaces as the Local Provider's 401/503 after dispatch. The account
commands, their serialization and the owner-authenticated consent condition stand.

## Context

`docs/central-authentication.md` required exclusive stopped ownership for account
commands. Inspection found that `account-cli.js` opens the auth store directly,
`startup.js` dispatches its `auth` branch without acquiring the startup lock, and
`central-auth.js` never checks Host state. The stopped-ownership requirement was
documentation drift left behind by ADR-0140's removal of the ownership ledger,
not implemented behavior. This finding is not permission to bypass the management
surface's authorization or admission boundaries.

`central-auth.js` serializes state reads and mutations through the protected auth
store transaction. Login additionally holds the separate login lock across browser
authorization and checks the expected generation again before committing. Logout
commits local token removal and a new generation before attempting remote revocation;
its result distinguishes confirmed, unconfirmed and not-applicable revocation.

Successful login or logout replaces the credential `generation`.
`native-auth.js` opens authorities pinned to `{ generation, registrationId }`;
`central-auth.js`'s `checkGeneration` rejects an old binding with
`auth/adoption-required`. Routine refresh keeps the generation, commits an `attempt`
marker before contacting the provider, and clears it only when replacement tokens
are committed. An uncertain refresh reports `auth/refresh-uncertain`; the retained
marker makes later resolution refuse with `auth/reauth-required`.

## Decision

WebUI-initiated login/logout/status are permitted while pshermes is running only
when all four conditions from the [dashboard design, section 5](../superpowers/specs/2026-11-16-pshermes-webui-dashboard-design.md#5-adr-0144-online-account-operations-through-the-management-surface) hold:

> (i) requested through the owner-authenticated dashboard routes with explicit consent,
> (ii) serialized through the auth store transaction, (iii) affected sessions are held at
> next admission until re-bound, and (iv) uncertain outcomes remain fail-closed.

This supersedes the stopped-ownership clauses in `docs/central-authentication.md`
for WebUI operations. ~~The CLI forms keep working unchanged; this ADR does not
remove them or add a stopped-ownership check to them.~~ Struck by
[ADR-0145](0145-dsh-web-only-startup.md): the pshermes CLI is deleted, so account
operations run through the dashboard only, under the same four conditions above.
Status remains redacted and may initialize authentication state through the store
transaction.

The dashboard slice re-binds affected managed ChatGPT authorities at the next
admission instead of failing the turn solely because the generation changed.
Pi re-opens its authority per admission; dsh and Hermes must re-open on
`adoption-required` at that boundary. Admission stays held until re-binding succeeds.
Logout of the active registration leaves subsequent admission at `login-required`.
No Host restart is required, and an in-flight turn is never cancelled or replayed
by an account operation. Credential re-binding does not change the session's native
owner, model or canonical history.

There is still no bearer export, `auth select`, device-code selector, provider
positional argument or `--method`. Only access credentials cross the private native
boundary; refresh tokens never leave the central store for native consumers or the
WebUI. The central provider flow alone uses them for renewal or revocation.
Uncertain refresh still blocks until explicit re-login. A restart, status read or
re-binding attempt cannot clear its `attempt` marker or retry a potentially consumed
refresh token. Redaction and identity verification for returning authorization remain
unchanged. Unconfirmed remote revocation is not reported as confirmed logout at the
provider, even though local credentials have been removed.

## Relationship to existing decisions

- [ADR-0133](0133-integrate-with-dsh-through-public-extension-seams.md) and
  [ADR-0136](0136-register-external-runtime-agents-without-replacing-the-native-factory.md)
  keep integration on public dsh extension seams without replacing its native factory
  or forwarding Hermes inference through the dsh loop.
- [ADR-0137](0137-central-model-provider-configuration-projection.md) continues to govern
  model/provider projection and pending configuration admission holds. Online account
  re-binding is not permission to hot-apply model configuration or API-key rotation.
- [ADR-0140](0140-one-startup-lock-instead-of-an-ownership-ledger.md) retains the single
  startup lock, separate protected-store locking, and removal of the ownership/request
  ledgers. This decision replaces its next-request failure on account replacement with
  a next-admission hold and re-binding, without restoring commissioning or retirement.
- [ADR-0141](0141-managed-chatgpt-route-is-a-native-hermes-provider.md) retains the native
  Hermes provider and `key_cmd` access-token delivery. This decision does not add a
  provider plugin or change the managed ChatGPT endpoint.
- [ADR-0145](0145-dsh-web-only-startup.md) removes the CLI this ADR retained; the
  four dashboard conditions above are now the only path for online account
  operations, and first-run sign-in happens on the dashboard's Setup surface.

## Consequences and trade-offs

- Owners can manage accounts from the running dashboard without stopping pshermes.
  Store serialization and expected-generation checks remain the safeguards for the
  dashboard routes themselves; stale operations can be refused.
- A committed account change invalidates older authorities. Re-binding must succeed
  before the next affected admission, and a signed-out or uncertain store remains a
  hold rather than a fallback to old credentials.
- Already-dispatched native work may finish using its admitted access credential.
  Local logout does not prove remote revocation or cancel that work.
- The single startup lock prevents duplicate pshermes instances, not account commands.
  Auth-store locks and the refresh attempt marker remain separate safeguards; no
  ownership ledger, request settlement ledger or recovery command is reintroduced.
