# Managed ChatGPT authentication

This implementation is under offline integration verification, not deployed. It uses pshermes's own Sign in with ChatGPT registration and public OpenAI Responses endpoint. It does not import Codex CLI credentials or use `openai-codex` as the registry provider.

## Configuration

> Drift: "ChatGPT Hermes uses `generated/hermes-chatgpt` inside the central directory" contradicts [ADR-0141](adr/0141-managed-chatgpt-route-is-a-native-hermes-provider.md). `hermes-auth-configuration.js` supplies a native `key_cmd`, and the Hermes route in `index.js` uses the existing native home and ambient environment, not a projected home. Correction of the retained claim below is deferred to a separate change.

Declare `providers.openai` with `auth: chatgpt`, `api: openai-responses`, and `baseUrl: https://api.openai.com/v1`. Do not supply `apiKeyEnv`, authentication headers or native provider aliases. Model capabilities, defaults and Harness selection remain in the central registry.

Use a dedicated managed Pi agent directory. ChatGPT Hermes uses `generated/hermes-chatgpt` inside the central directory, with the existing installed Hermes binary: this is separate private configuration/history, not another installation. The existing API-key Hermes home is unchanged. Generated files must not be edited manually.

Startup uses the single lock in the canonical configuration directory defined by [ADR-0140](adr/0140-one-startup-lock-instead-of-an-ownership-ledger.md). There is no ownership ledger or commissioning step. The protected authentication store retains its separate transaction and login locks.

## Account commands

The CLI forms remain available unchanged:

```sh
pshermes auth status --config-dir <absolute-central-dir>
pshermes auth login --config-dir <absolute-central-dir> --consent
pshermes auth login --config-dir <absolute-central-dir> --registration <saved-id> --consent
pshermes auth logout --config-dir <absolute-central-dir>
pshermes auth logout --config-dir <absolute-central-dir> --registration <saved-id>
```

Equivalently invoke `node <adapter>/src/startup.js auth ...`. Put `auth` before its options. These commands are dispatched before model preflight, so a missing grant does not prevent login. Status is redacted and may initialize authentication state.

[ADR-0144](adr/0144-online-account-operations-through-the-management-surface.md) permits WebUI-initiated login/logout/status while pshermes is running only when all four conditions hold: (i) requested through the owner-authenticated dashboard routes with explicit consent, (ii) serialized through the auth store transaction, (iii) affected sessions are held at next admission until re-bound, and (iv) uncertain outcomes remain fail-closed. This does not remove or change the CLI forms.

The former stopped-ownership requirement was documentation drift after ADR-0140: `account-cli.js` opens the store directly, the `startup.js` auth branch does not acquire the startup lock, and `central-auth.js` does not check Host state. That finding does not authorize bypassing the dashboard boundary.

`login --consent` opens the official browser authorization flow. URLs and credentials are not printed. There is no device-code selector, provider positional argument, `--method`, bearer export or `auth select` command. Historical planning examples using those forms are superseded by this page. Ctrl+C cancels the operation.

Registrations have separate stable IDs and labels even when emails match. Selecting a saved registration requires returning browser authorization; identity must match before activation. Switching retains the previous registration's protected tokens but inactive registrations do not infer or refresh. Logout removes local credentials before attempting remote revocation; inspect the returned confirmed/unconfirmed/not-applicable result rather than assuming remote revocation succeeded.

## Runtime and recovery

The ordinary central launcher acquires the startup lock before launching dsh; the plugin acquires or adopts it and releases it on disposal. A live holder refuses a second instance. After a crash, aborted sign-in or reboot, the next start can reclaim a stale startup lock. There is no commissioning, ownership ledger, abandonment audit, `recover abandon` or `recover retire-owner` command. Startup configuration projection still requires stopped affected runtimes and the launcher's explicit `--stopped`; that is not an account-command requirement.

Before publication, preflight validates the existing protected grant without refreshing it. Managed credential authorities bind to the auth store's `{ generation, registrationId }`. The managed runtime validates the bound registration at session/input admission and before every native model request, including tool-loop continuation within a turn. Central renewal is serialized; only OpenAI access tokens reach native request clients. Refresh tokens remain in the protected central store and are used only by the central provider flow, not exported to native consumers or the WebUI.

Successful login or logout replaces the generation, so an older authority encounters `adoption-required`. ADR-0144 requires the dashboard slice to hold affected sessions at their next admission until the authority re-binds, instead of failing the turn solely on the generation change. Logout of the active registration leaves the next admission at `login-required`. This does not cancel an in-flight turn, replay a request, change the native session owner or rewrite history.

Uncertain refresh remains fail-closed. `central-auth.js` commits an `attempt` marker before refresh; failure to establish and commit replacement tokens reports `refresh-uncertain`, and the retained marker blocks later resolution with `reauth-required`. Only explicit re-login can restore use of that registration. Process exit, reboot, a reclaimed startup lock or re-binding does not clear refresh uncertainty or authorize retrying a potentially consumed refresh token. Use `pshermes auth login --config-dir <same-dir> --registration <saved-id> --consent` for returning authorization; account identity must match before fresh tokens are activated.

Do not delete lock or authentication records to bypass a refusal. Preserve protected authentication state. Auth-store locks are not stolen on a timeout; dead-holder lock recovery does not erase the refresh attempt marker. There is no public force-repair command. Invalid or unreadable credentials and unresolved refresh attempts continue to refuse managed use.

Unknown inference outcomes are distinct from uncertain refresh. Under ADR-0140 there is no durable managed-request settlement ledger: the native harness reports the request's outcome, and pshermes neither resolves it nor automatically resends it. The operator decides whether to submit new work, acknowledging possible remote completion and billing. A process exit or reboot is not proof of remote settlement; native session reconciliation requirements remain in force.

## Runtime qualification caveats

> Drift: "Managed Hermes disables background review, title generation/model upgrades and isolated turns" contradicts [ADR-0141](adr/0141-managed-chatgpt-route-is-a-native-hermes-provider.md). `hermes-auth-configuration.js` supplies `key_cmd`; `model-configuration.js` projects the native provider row, and the Hermes route in `index.js` uses the user's home without auxiliary-task overrides. Correction of the retained claim below is deferred to a separate change.
>
> Drift: "an automatic title request cannot obtain a central receipt" and "Dsh failure logs contain only the central request/session IDs" retain ledger terminology removed by ADR-0140. `central-request.js` records no requests; `dsh-auth.js` still checks the process-local agent-loop envelope and logs the session ID plus allowlisted facts, without a central request ID. Correction of these retained claims below is deferred to a separate change.

Background inference is not qualified. Managed Hermes disables background review, title generation/model upgrades and isolated turns; managed Pi disables unqualified warming/compaction. Unchanged Hermes auxiliary constructors can bypass ordinary provider hooks, so those legacy hooks are **not** the safety boundary. Product SIWC tests separately require refusal before HTTP when provider setup or fallback is unusable.

Managed dsh accepts only the installed Host's process-local agent-loop request envelope; an automatic title request cannot obtain a central receipt merely because its session's agent is running. API-key routes retain native behavior. Dsh failure logs contain only the central request/session IDs, phase, terminal observation and allowlisted HTTP/transport/quota facts; native failure snapshots remain redacted and unchanged. A quota code alone never settles an unknown request.

## Qualification limits

Tests use disposable roots, synthetic tokens and blocked external networking. The composed test runs generated configuration through startup and real `index.apply`, real Hermes serve, Pi RPC and two concurrent dsh Controller sessions, including shutdown. Its carrier, command registry and Workspace leaves are local fixtures; it is not browser or full Workspace authorization qualification. Windows is exercised; POSIX execution, power-loss durability, real sign-in, owner rollout and Pi 1.5 compatibility are not established.
