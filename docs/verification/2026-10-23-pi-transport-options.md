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
| Consistency with the existing architecture | **Contradicts ADR-0061** (no runner agent loop inside the adapter) | The accepted design (ADRs 0061/0132/0134, MVP.md) |
| Session identity | `SessionManager` is authoritative; must open/continue by id or path (documented example, not yet probed) | `--session-id <id>` is explicit and does exactly what our mapping needs |
| Version coupling | Adapter must resolve Pi's package inside a release directory | Adapter must resolve Pi's CLI inside a release directory |
| Windows specifics | In-process, no shell/pipe issues | Launcher unusable; must spawn `node <cli>`; piped stdin was unresponsive in probes |

## Recommendation

**RPC.** This is not a judgement call: the accepted architecture already fixes the
transport, and my earlier SDK-first recommendation in this file was wrong because
I compared the two techniques without checking the ADRs first.

- ADR-0061: "an embedded Pi Adapter controls a separate Pi process over native Pi
  RPC … This does not move the runners' native agent loops inside the Adapter."
- ADR-0132: thin embedded adapters over "Hermes TUI Gateway JSON-RPC, Pi RPC and
  dsh internal integration".
- ADR-0134: "A **Pi child** is a process pshermes starts (`pi --mode rpc`)".
- `docs/MVP.md`: `pshermes Pi adapter → Pi RPC → Pi native child task`.

So the SDK's one real advantage — no second process — is exactly what ADR-0061
rules out: importing `createAgentSession` would put Pi's agent loop and its
process state inside the dsh Host, which the ADR forbids and which would also put
Pi's memory, extension runtime and failure modes in the same fault domain as the
user's chat. The SDK is therefore useful *at most* as an implementation detail
for a subprocess client (its `RpcClient`), never as the transport.

The consequence is that the RPC findings above are work to do, not a reason to
take the other branch:

1. Start the real CLI (`dist/bundle/cli.js`) with `PI_MANAGED_INSTALL_ROOT`; the
   managed `pi.cmd` launcher cannot be a long-lived child because it is
   `spawnSync` with inherited stdio.
2. Answer `extension_ui_request` records with `extension_ui_response` (project
   trust and any extension prompt), or configure the child so they do not arise;
   this is the observed blocker, not framing.
3. Prove `prompt` → streamed events → `abort` → resume by `--session-id`.

Keep the same supervision, session-index and "outcome unknown" gate the Hermes
adapter already uses, and report an unavailable Pi runtime rather than falling
back to dsh.

## Spike to run before building the Pi slice

Bounded, no UI work, all failures reported as blocked. All of it over RPC:

1. Spawn `node dist/bundle/cli.js --mode rpc …` directly and get one `response`
   back for `get_state`.
2. Identify every `extension_ui_request` the child emits and answer it; record
   which ones are project trust, model choice or extension prompts.
3. Stream one `text_delta` for a one-word prompt; measure submission→first text.
4. `abort` mid-stream; confirm the partial text is retained and no turn is lost.
5. Reopen the same Pi session via `--session-id` and confirm the prior turn is
   present, then confirm a second prompt continues that same native session.
6. Kill the child mid-turn and confirm the adapter reports an unknown outcome and
   refuses to resend (the same gate as Hermes).

Probe artefacts: `%TEMP%/pi-rpc-smoke.mjs`, `%TEMP%/rpcclient-probe*.mjs`; JSON
mode output `%TEMP%/pi3.out`. No Pi session was created and no credentials or
auth material are recorded here.
