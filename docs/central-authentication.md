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

Uncertain refresh or inference outcomes, process-identity failures and failed durable settlement block further use. Do not delete lock, ownership, request or authentication records to bypass a refusal. Preserve protected evidence; process exit alone does not resolve the remote outcome. There is no lock-TTL stealing or public force-repair command. Reboot/boot-identity changes require explicit recovery and reauthorization, not automatic replay of a potentially consumed refresh token.

For unknown **inference** requests only, [ADR-0138](adr/0138-explicit-audited-abandonment-of-unknown-managed-requests.md) authorizes a distinct operator loss policy: after all recorded process identities are verified exited, explicitly abandon every exact retained request while acknowledging possible remote completion and billing. This keeps an immutable-in-product protected audit snapshot with outcome `unknown`; it does not claim settlement, clear refresh uncertainty, edit histories/credentials, or replay anything. For same-boot recovery the bound stored authentication must still match and be settled. Same-boot unadopted consumers or unknown OS inspection refuse; authentication lock/uncertainty or a mismatched request set always refuses without releasing ownership. An unresolved active refresh/logout attempt refuses even if a boot change also reports reauthorization-required. Windows prior-boot retirement is permitted only with fresh OS boot/start ticks strictly proving every retained identity belongs to the same earlier boot; malformed, mixed or future identities and opaque non-Windows boot transitions refuse. After that strict prior-boot proof, the complete former owner may include unadopted reservations: their exact tickets and null identities remain in the unknown-outcome audit, without being represented as observed process exits. This advances ownership only: credentials remain unchanged and barred until explicit returning authorization.

```sh
pshermes recover abandon --config-dir <same-absolute-central-dir> --request <exact-id> [--request <another-exact-id>] --acknowledge-possible-remote-completion-and-billing
```

This operation does not stop processes. Stop only explicitly authorized installation-owned processes and verify exit before invoking it. Same-boot success permits ordinary startup of that installation, subject to native session reconciliation. Prior-boot success reports `reauthorizationRequired:true` and the same saved registration ID; startup remains barred. Use `pshermes auth login --config-dir <same-dir> --registration <that-id> --consent` for a fresh official returning authorization, not another installation, credential copy or refresh retry. Account identity must match before fresh tokens are activated. The retained prior-boot audit durably enforces this saved registration at account-operation and startup boundaries: omitted/different login selections and logout refuse before OAuth or credential mutation until matching returning authorization succeeds; status remains available on the current ownership boot, not across a boot change. Completion is proven by the saved registration's authorization boot, which only verified login advances, so no separate clear-required write can be lost after successful authorization. Later ordinary account switches do not reinstate a completed recovery requirement. Only new explicit work may then be submitted. The PR22 preview use requires independent review and separate execution approval. The [2026-11-08 follow-through record](verification/2026-11-08-siwc-followthrough.md) distinguishes the executed, audited prior-boot retirement from subsequent returning authorization and live qualification.

If another Windows reboot occurs before that returning authorization, the same explicit `auth login --registration <that-id> --consent` may atomically advance ownership boot and reserve ordinary repair ownership only for a commissioned installation with owner exactly null and the pending qualifying audit. Protected auth must retain the audit's exact active registration/generation, settled saved credentials, and no pending registration or unresolved refresh/logout attempt anywhere in the store. Strict numeric Windows ordering and fresh current operator/executor identities and ancestry remain mandatory; historical audit PIDs are not inspected. Auth's authorization boot may be older than the retirement boot. Auth, audits and histories remain unchanged before ordinary client/issuer/subject-verified OAuth. Status, startup, logout, omitted/different login, completed recovery and any existing owner get no cross-boot exception. Clean OAuth failure releases repair ownership on the advanced boot without clearing the hold; same-boot status remains allowed, and another reboot may retry the same bounded login without new abandonment evidence. A lost reservation response or failed cleanup can strand repair ownership and requires separate inspection, never an automatic bypass. Exclusion covers cooperating public account/native/request writers through ownership admission, not private auth calls lacking exclusion or direct filesystem writers.

For a bound startup owner with **zero pending managed requests** after a proved Windows reboot, [ADR-0139](adr/0139-explicit-prior-boot-retirement-with-no-pending-requests.md) provides a separate explicit operation:

```sh
pshermes recover retire-owner --config-dir <same-absolute-central-dir> --previous-boot <exact-old-windows-boot-ticks> --registration <same-saved-id> --acknowledge-prior-boot-retirement
```

It refuses same-boot ownership, any reserved/dispatched/uncertain request, incomplete or unbound ownership, unsupported boot evidence, account/generation/boot mismatch, pending registration and unresolved refresh/logout. It atomically retains the whole former owner with `outcome: no-pending-requests` and `acknowledgment: prior-boot-owner-retirement` in the existing protected recovery ledger, preserving earlier audits. This outcome describes the local ledger only; it is not proof of remote settlement. Authentication and histories stay unchanged. Startup remains barred until explicit same-registration returning authorization, including after another reboot before login. A reused PID is never terminated. Retained-preview execution requires independent review, explicit approval, durable pre-mutation evidence and correlated readback; do not repeat after an ambiguous result.

Background inference is not qualified. Managed Hermes disables background review, title generation/model upgrades and isolated turns; managed Pi disables unqualified warming/compaction. Unchanged Hermes auxiliary constructors can bypass ordinary provider hooks, so those legacy hooks are **not** the safety boundary. Product SIWC tests separately require refusal before HTTP when provider setup or fallback is unusable.

Managed dsh accepts only the installed Host's process-local agent-loop request envelope; an automatic title request cannot obtain a central receipt merely because its session's agent is running. API-key routes retain native behavior. Dsh failure logs contain only the central request/session IDs, phase, terminal observation and allowlisted HTTP/transport/quota facts; native failure snapshots remain redacted and unchanged. A quota code alone never settles an unknown request.

## Qualification limits

Tests use disposable roots, synthetic tokens and blocked external networking. The composed test runs generated configuration through startup and real `index.apply`, real Hermes serve, Pi RPC and two concurrent dsh Controller sessions, including shutdown. Its carrier, command registry and Workspace leaves are local fixtures; it is not browser or full Workspace authorization qualification. Windows is exercised; POSIX execution, power-loss durability, real sign-in, owner rollout and Pi 1.5 compatibility are not established.
