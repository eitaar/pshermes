# Upstream verification report — 2026-10-20

Scope: the claims behind ADR-0133, ADR-0134, ADR-0135 and Issues #3 to #6, checked against the pinned upstream versions before those documents were changed.

Method: two kinds of evidence, never mixed.

- **Executed** — a command was run in this environment and its output read.
- **Source** — a file in the pinned checkout was read. Source inspection is not an end-to-end test and is labelled as such.
- **Not tested** — no executable check exists yet; the claim stays open and is assigned to an issue.

Pinned versions: dsh `0.2.1-rc.2`, commit `687f282` (`package.json` version and `git log -1` both match). Hermes Agent `0.22.2 (2026.9.24)`. Pi `1.3.0`.

## Executed checks

| Check | Command | Result |
|---|---|---|
| dsh pin matches the checkout | `git log -1`, `package.json` version | pass: `687f282`, `0.2.1-rc.2` |
| Hermes build | `hermes --version` | pass: `v0.22.2 (2026.9.24)`, Python 3.14.7, git install |
| Hermes backend surface | `hermes serve --help` | pass: described as the JSON-RPC/WebSocket gateway; defaults `127.0.0.1:9119`; `--port 0`; `--isolated`; `--stop` stops every server |
| Hermes headless turn path | `hermes chat --help` | pass: `--format stream-json`, `--pass-session-id`, `--resume`, `--oneshot` |
| dsh headless child path | `dsh headless --help` | pass: `--json`, `--session-id` (adopt or resume) |
| Hermes and Pi binaries on PATH | `which hermes`, `which pi` | fail for Hermes: not on PATH, absolute path required. Pi resolves to `1.3.0` |
| Hermes readiness sentinel | `hermes serve --host 127.0.0.1 --port 0 --skip-build` | pass: stdout carried `HERMES_BACKEND_READY port=63614` then `Hermes backend listening on 127.0.0.1:63614` |
| WS upgrade with the process session token | raw RFC6455 client, `GET /api/ws?token=…` + `Sec-WebSocket-Protocol: hermes-gateway-v1` | pass: `101 Switching Protocols` |
| First frame after accept | same client | pass: `event gateway.ready` |
| JSON-RPC round trip | same client, `client.capabilities` | pass: result carries `server_requests` |
| Unknown-parameter handling | same client, `config.get` with no key | pass as reachability: error `4002 unknown config key` |
| Upgrade without a credential | same path, no `token` | pass: `403` |
| Upgrade with a wrong token | same path, `token=not-the-token` | pass: `403` |
| Desktop exemption needed for loopback tokens | launch with and without `HERMES_DESKTOP=1` | pass both ways: token alone is sufficient |

## Source checks

### Hermes 0.22.2 (`%LOCALAPPDATA%\hermes\hermes-agent`)

| Claim | Verdict | Source |
|---|---|---|
| `--isolated` is not state isolation; it only keeps attach-first discovery from adopting the process | verified | `hermes_cli/web_server.py` (`start_server` docstring, spawn-ledger note) |
| A second `serve` for the same home attaches to the first instead of binding a second port | verified | `hermes_cli/web_server.py` (host rendezvous comment and `_publish_host_rendezvous`) |
| Readiness is announced on stdout as `HERMES_BACKEND_READY port=<n>` | verified | `hermes_cli/web_server.py` (`_write_machine_sentinel_line`) |
| State root is `HERMES_HOME` (context override → env → platform default); profiles live under `<home>/profiles/<name>` | verified | `hermes_constants.py` (`hermes_home`, `named_profile_home`) |
| WS endpoint is `/api/ws` | verified | `hermes_cli/main.py` comments, `evals/**` clients |
| Loopback bind without an off-loopback `dashboard.public_url` does not require auth; otherwise a single-use `?ticket=` from `POST /api/auth/ws-ticket` is required | verified | `hermes_cli/web_server.py` (`should_require_auth`, `should_require_dashboard_auth`), `hermes_cli/dashboard_auth/ws_tickets.py` |
| Unrestricted execution is per session via `config.set` (`yolo`, `approval_mode`), not a global config rewrite | verified | `tui_gateway/methods_config_set.py` (`_set_yolo`, `_SESSION_SCOPED_KEYS`) |
| A custom tool can be offered to Hermes through an MCP server registration | verified as a documented surface, not exercised | `config.yaml` `mcp_servers:` block, `website/docs/user-guide/features/mcp.md` |
| `delegate_task` is Hermes' own subagent tool, not a Pi/dsh delegate | verified | `agent/agent_runtime_helpers.py`, `acp_adapter/tools.py` |

### dsh 0.2.1-rc.2 (`packages/**`)

| Claim | Verdict | Source |
|---|---|---|
| The agent factory slot is single-occupant; `AgentLoop` registers itself | verified | `packages/core/agent/src/index.ts` (`setFactory` throws on a second registration), `packages/core/agent-loop/src/index.ts` |
| Approval policy is per session, read from the last `approval/policy` event | verified | `docs/subsystems/approval.md` (`effectivePolicy(session)`) |
| `ctx.permissionPresets.set(session, name)` switches one session's preset through each knob setter | verified | `docs/subsystems/permission-presets.md` |
| The web profile actually composes the permission-preset layer | verified | `packages/bundle/base/package.json` (`@deepseek-ai/dsh-permission-presets`), `~/.dsh/profiles/web/package.json` (bundles `dsh-base`) |
| Shipped presets include `danger-full-access` (sandbox `danger-full-access`, approval `never`) | verified | `docs/subsystems/permission-presets.md` |
| `ctx.sessions.create()` is independent of the Agent lifecycle; a session published outside it persists nothing | verified | `docs/subsystems/session.md` (`ctx.sessions`) |
| Sidebar membership is the workspace record's `sessionIds`, filtered by `candidateMatches`; `attachSession` requires the session header cwd to realpath-match the workspace path | verified | `packages/workspace/workspace/src/entity.ts` (`sessionIds`, `attachSession`) |
| Live assistant deltas are client-side reconstructions from `AssistantStreamRecord`, which the dsh agent loop produces | verified | `packages/api/session-controller/src/client/sessions/assistant-stream.ts`, `packages/core/agent-loop/src/assistant-stream.ts` |

## Contradictions found and resolved

1. **ADR-0135 claimed `--isolated` gives profile separation.** It does not; it only suppresses attach-first adoption. Rewritten: one installation, one state area, no separate home, with the sharing consequences stated.
2. **ADR-0134 claimed unrestricted execution happens only in processes pshermes starts**, while Issue #6 proposed an in-Host child through `ctx.agents.create()`. Rewritten as a per-session rule, with the missing process isolation stated as an accepted limit and `dsh --profile headless` recorded as the migration point.
3. **`hermes serve --stop` stops every Hermes web server**, so it cannot be used for lifecycle management. Recorded as a prohibition in ADR-0135.

## Not tested — open, and owned by an issue

| Open question | Owner |
|---|---|
| Whether a plugin-created agentless dsh session appears in the sidebar, accepts submission, renders, and survives a host restart | #3 |
| Whether the workspace attach path works for a session whose header is written by a plugin | #3 |
| Whether a plugin can publish live assistant deltas, or whether the MVP is completion-only | #3 |
| Whether `prompt.submit` completes a turn and the returned session id continues the same native session | #4 |
| Whether the gated ticket path (`POST /api/auth/ws-ticket`) behaves as read | #4 |
| Whether crash restart with backoff and re-attach behave as designed | #4 |
| Whether a Hermes turn keeps session identity across two submissions through `prompt.submit` | #4 |
| Whether an MCP server registered in the Hermes config is callable from a Hermes turn, and whether the delegation contract survives that call | #5 |
| Whether switching one dsh session to `danger-full-access` leaves concurrent sessions and future-session defaults unchanged | #6 |
| Whether a synchronous delegation returns before the Hermes turn budget expires, for both Pi and dsh | #5, #6 |

No dsh plugin PoC exists and no unrestricted runtime was launched. A Hermes backend was started, connected and queried as listed above, then stopped; `prompt.submit` was deliberately not exercised because it spends quota and writes to the shared Hermes state.

## Next concrete step

Issue #3: build the smallest Cordis plugin that creates one agentless dsh session with a workspace-matching cwd, attaches it to the workspace record, replaces the composer and view for that session, and records each of the #3 checks above as pass, fail or blocked.
