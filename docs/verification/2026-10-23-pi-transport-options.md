# Pi transport options: SDK vs RPC (2026-10-23)

Comparing the two documented ways for the pshermes adapter to drive Pi, against
what this adapter actually needs: create a Pi-owned conversation from the dsh
WebUI, stream its text into Chat, Stop it, resume the same Pi session later, and
never corrupt anyone's history.

All facts below are from the installed package
`@earendil-works/pi-coding-agent@1.4.0` (`~/.pi/agent/install/releases/1.4.0`),
its shipped docs, and probes run on this machine.

## What each one is

| | SDK | RPC |
| --- | --- | --- |
| Boundary | In-process Node import | Child process, JSONL over stdio |
| Entry | `createAgentSession()` → `AgentSession` | `pi --mode rpc` |
| Prompt | `session.prompt(text)` (resolves when the run finishes) | `{"type":"prompt","message":…}` → `response.disposition` |
| Streaming | `session.subscribe(event => …)`, `message_update`/`text_delta` | JSONL events, same families |
| Stop | `session.abort()` (waits for idle) | `{"type":"abort"}` |
| Queue control | `steer()`, `followUp()` | `steer`, `follow_up`, `clear_queue` |
| Session store | `SessionManager` — persistent by default, or `inMemory()` | `--session`, `--session-id`, `--resume`, `--session-dir` |
| Teardown | `session.dispose()` | process exit |
| Documented for | "Node.js or Bun hosts that want complete API access" | "other languages, isolated processes, IDEs, custom clients" |

Both use the same agent, tools, resources and Pi session files; the difference is
only the boundary.

## Probes actually run

| Probe | Result |
| --- | --- |
| `pi --version` via the managed launcher | 1.4.0 |
| `--mode json --print` with one trivial prompt | **Works** — 34 KB of JSONL events, exit 0. So the runtime, auth and models are healthy |
| `--mode rpc` with piped `get_state` (3 variants, incl. `--session-id`) | **No response ever**; stdout empty, only a startup warning on stderr, process alive until killed |
| `RpcClient` from the SDK (official subprocess wrapper) | Starts and emitted **3 `extension_ui_request` records** before answering anything; a repeat run emitted none at all |
| `import('…/dist/index.js')` | Works; exports `createAgentSession`, `AgentSession`, `SessionManager`, `createAgentSessionRuntime`, `RpcClient` |
| Managed `pi.cmd` / `pi-launcher.js` | `spawnSync` + `stdio: "inherit"` — **cannot** be used as a long-lived child; a client must spawn the real CLI (`dist/bundle/cli.js`) with `PI_MANAGED_INSTALL_ROOT` |

The RPC failures are not "RPC is missing": `--mode rpc` is documented for 1.4.0
and the changelog references it repeatedly. The likely blocker is the
**extension UI handshake** — `extension_ui_request` records must be answered with
`extension_ui_response` before the session proceeds, and my raw client answered
nothing. That is a real integration surface, not a typo.

## What that means for pshermes

| Concern | SDK | RPC |
| --- | --- | --- |
| Extra protocol to implement | None beyond typed events | Command/response correlation, framing rules (LF only, never `readline`), deadlines, startup failure, exit handling |
| Extension UI | Not in the CLI path; a host supplies `DefaultResourceLoader`/inline extensions. Project-trust handling still needs a decision | **Must** bridge `extension_ui_request` → `extension_ui_response`, including project trust and any extension prompt; observed at startup, before any command answered |
| Crash blast radius | Pi code runs **inside the dsh Host**; a Pi bug can take the whole UI down (we already paid for one Host-crash cycle) | Pi dies alone; the adapter reports an unavailable runtime |
| Process lifecycle | Nothing to supervise; but every Host restart recreates sessions and plugin unload must `dispose()` | Spawn, supervise, restart with backoff, avoid orphans on plugin unload |
| Cost at plugin load | Heavy import (bundled CLI runtime is tens of MB) into a Host that also serves native dsh | Host stays lean; a child starts on demand |
| Consistency with what exists | New pattern for this repo (Hermes is a separate process over a gateway) | Same shape as the Hermes adapter: spawn, JSON-RPC, session index, pending/checkpoint gate |
| Session identity | `SessionManager` is authoritative; must open/continue by id or path (documented example, not yet probed) | `--session-id <id>` is explicit and does exactly what our mapping needs |
| Version coupling | Adapter must resolve Pi's package inside a release directory | Adapter must resolve Pi's CLI inside a release directory |
| Windows specifics | In-process, no shell/pipe issues | Launcher unusable; must spawn `node <cli> `; piped stdin was unresponsive in probes |

## Recommendation

**Start with the SDK, and keep RPC as the fallback.** Reasons, in order:

1. The extension-UI handshake is the thing most likely to make a chat product
   feel broken: it appears *before* any prompt, varies between runs, and answers
   for project trust and extension prompts we would have to fabricate. The SDK
   path is the one Pi documents for embedding into a host.
2. Fewer moving parts: no second protocol, no supervision, no orphan risk, and
   the event objects are typed rather than re-parsed JSONL.
3. Stop and streaming both have first-class APIs (`abort()`, `subscribe`) that
   map onto the dsh projection exactly as the Hermes path does.

The honest cost is crash blast radius. That is not hypothetical here — the last
cycle was spent repairing Host-crash damage — so the SDK route needs:

- load Pi **lazily**, only when the user opens a Pi conversation;
- never let Pi own process signals, cwd or global env;
- `dispose()` on plugin unload and on Host teardown;
- keep the existing "outcome unknown" gate for Pi too.

If the spike shows the SDK cannot avoid those costs (for example it installs
global handlers, or a Pi-owned session cannot be disposed cleanly), switch to RPC
and accept the extension-UI bridge — the session/RPC plumbing already exists in
this adapter.

## Spike to run before building the Pi slice

Bounded, no UI work, all failures reported as blocked:

1. `createAgentSession({ cwd })` and `dispose()` in a plain Node script.
2. Stream one `text_delta` for a one-word prompt; measure submission→first text.
3. `abort()` mid-stream; confirm the partial text is retained and nothing throws.
4. Reopen the same Pi session by id/path and confirm the prior turn is there.
5. Confirm the import adds no `process.on('SIGINT'…)`, unhandled-rejection hook or
   global `uncaughtException` handler, and that `dispose()` leaves nothing running.
6. Repeat once inside the dsh Host (plugin-loaded) to prove the import resolves
   from the plugin's module graph and does not disturb native dsh.

Probe artefacts: `%TEMP%/pi-rpc-smoke.mjs`, `%TEMP%/rpcclient-probe*.mjs`; JSON
mode output `%TEMP%/pi3.out`. No Pi session was created and no credentials or
auth material are recorded here.
