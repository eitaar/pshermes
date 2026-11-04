# Managed ChatGPT authentication

This implementation is under offline integration verification, not deployed. It uses pshermes's own Sign in with ChatGPT registration and public OpenAI Responses endpoint. It does not import Codex CLI credentials or use `openai-codex` as the registry provider.

## Configuration

Declare `providers.openai` with `auth: chatgpt`, `api: openai-responses`, and `baseUrl: https://api.openai.com/v1`. Do not supply `apiKeyEnv`, authentication headers or native provider aliases. Model capabilities, defaults and Harness selection remain in the central registry.

Use a dedicated managed Pi agent directory. ChatGPT Hermes uses `generated/hermes-chatgpt` inside the central directory, with the existing installed Hermes binary: this is separate private configuration/history, not another installation. The existing API-key Hermes home is unchanged. Generated files must not be edited manually.

ChatGPT requires commissioned `.pshermes-ownership` and guarded Host startup. Commissioning is currently an internal trusted-absence operation, not a public CLI command. It must establish that legacy consumers are absent; a `--stopped` assertion alone cannot commission an existing installation. There is no automatic production cutover in this change.

## Account commands

For an already commissioned, stopped installation:

```sh
pshermes auth status --config-dir <absolute-central-dir>
pshermes auth login --config-dir <absolute-central-dir> --consent
pshermes auth login --config-dir <absolute-central-dir> --registration <saved-id> --consent
pshermes auth logout --config-dir <absolute-central-dir>
pshermes auth logout --config-dir <absolute-central-dir> --registration <saved-id>
```

Equivalently invoke `node <adapter>/src/startup.js auth ...`. These commands are dispatched before model preflight, so a missing grant does not prevent login. **All account commands, including status, require exclusive stopped ownership.** Status is redacted; it is not a live-monitoring command and may initialize authentication state on a commissioned installation.

`login --consent` opens the official browser authorization flow. URLs and credentials are not printed. There is no device-code selector, provider positional argument, `--method`, bearer export or `auth select` command. Historical planning examples using those forms are superseded by this page. Ctrl+C cancels the operation.

Registrations have separate stable IDs and labels even when emails match. Selecting a saved registration requires returning browser authorization; identity must match before activation. Switching retains the previous registration's protected tokens but inactive registrations do not infer or refresh. Logout removes local credentials before attempting remote revocation; inspect the returned confirmed/unconfirmed/not-applicable result rather than assuming remote revocation succeeded.

## Runtime and recovery

Start through the ordinary central launcher with `--guarded --stopped`. Before publication, preflight validates the existing protected grant without refreshing it. At session admission and each model request, the managed runtime validates ownership and the bound registration. Central renewal is serialized; only OpenAI access tokens reach native request clients. Refresh tokens remain in the protected central store.

Uncertain refresh or inference outcomes, process-identity failures and failed durable settlement block further use. Do not delete lock, ownership, request or authentication records to bypass a refusal. Preserve protected evidence, establish actual process exit and resolve the recorded outcome before trusted repair. There is no lock-TTL stealing or public force-repair command. Reboot/boot-identity changes require explicit recovery and reauthorization, not automatic replay of a potentially consumed refresh token.

Background inference is not qualified. Managed Hermes disables background review, title generation/model upgrades and isolated turns; managed Pi disables unqualified warming/compaction. Unchanged Hermes auxiliary constructors can bypass ordinary provider hooks, so those legacy hooks are **not** the safety boundary. Product SIWC tests separately require refusal before HTTP when provider setup or fallback is unusable.

## Qualification limits

Tests use disposable roots, synthetic tokens and blocked external networking. The composed test runs generated configuration through startup and real `index.apply`, real Hermes serve, Pi RPC and two concurrent dsh Controller sessions, including shutdown. Its carrier, command registry and Workspace leaves are local fixtures; it is not browser or full Workspace authorization qualification. Windows is exercised; POSIX execution, power-loss durability, real sign-in, owner rollout and Pi 1.5 compatibility are not established.
