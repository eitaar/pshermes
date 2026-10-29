# pshermes MVP — build the smallest useful cross-harness path

> **Implementation priority, not a new architectural authority.** Accepted domain ADRs remain valid; later-phase features are deferred, not rejected. This document exists to stop the design from growing faster than the working software.

## One user journey

**Two required end-to-end paths:** `dsh WebUI → Hermes → Pi` and `dsh WebUI → Hermes → dsh`. The pshermes Control Plane connects them without putting the dsh agent loop between the WebUI and Hermes.

```text
User
  └─ dsh WebUI (frontend/client; no dsh agent loop for Hermes chat)
       └─ pshermes local Control Plane (route/session + task status)
            └─ Hermes native TUI Gateway JSON-RPC (parent conversation)
                 └─ delegation tool
                      ├─ pshermes Pi adapter  → Pi RPC → Pi native child task
                      └─ pshermes dsh adapter → dsh internal integration → dsh native child task
                                ↳ status/result reference → Hermes parent + dsh WebUI
```

The dsh WebUI integration now uses registered external-runtime Agent handles
beside the unchanged native factory (ADR-0136). The existing composer and Chat
remain in place; Hermes/Pi turns do not run an extra dsh inference loop. See
[current implementation status](STATUS.md) for delivery and remaining checks.

## Original MVP delivery sequence

This sequence defines the delegation milestone, not today's work order. The
owner has prioritized usable direct runtime chats and their display integration
before delegation (#5/#6). Direct Pi chat is already available as a preview;
that does not imply Hermes-to-Pi delegation is implemented.

### Required paths

1. **WebUI to Hermes** — make one existing dsh WebUI conversation send/receive one Hermes turn through a local Control Plane route. Test Hermes session identity and incremental output if the native backend supports it.
2. **Minimal native adapters** — wire the Hermes `serve` JSON-RPC backend, Pi RPC and the dsh child integration behind the smallest existing embedded adapter contract. No ACP and no cross-runtime abstraction that duplicates the native agent loops.
3. **Hermes → Pi** — expose one explicit delegation entry point to Hermes and run a small safe Pi task natively. Track a task ID, running/completed/failed state, and a result reference.
4. **Hermes → dsh** — same delegation contract, executing the child in the native dsh loop. Avoid treating the parent Hermes conversation as a dsh task.
5. **Display + smoke test** — display parent output and both child outcomes in dsh WebUI; test each complete path locally and verify that canonical history and MCP/tool execution remain native.

**Delegation in this milestone is synchronous.** The Hermes tool call waits for the child to finish and returns its outcome in the same turn. The accepted asynchronous Child Task inbox architecture (ADRs 0002, 0007, 0025) is post-MVP; the MVP produces a minimal result and status record, not a durable task with acknowledgement and reattachment.

**Definition of done:** from dsh WebUI, the user can use Hermes to delegate separate tasks to both Pi and dsh and inspect meaningful results; a simple repeatable test covers both paths.

## Minimal infrastructure for this milestone

- Local only. Reuse the accepted native interfaces; adapters stay embedded in Control Plane but native runners stay separate.
- Prefer a simple task/status map over a general orchestration engine. Durable recovery and richer views are later milestones unless the smoke test reveals an immediate need.
- Keep a small predictable safe test scope and disclose which native permissions are active. **Do not market this as production-safe centrally enforced tool approval** until ADR-0069/0079 coverage is verifiably implemented. No silent authorization bypass outside an explicitly chosen execution profile.
- Reuse native session, streaming, tool and MCP behavior rather than cloning it inside pshermes.

## Later (accepted architecture, not MVP gate)

- Central per-tool approval engine, reusable grants, full coverage proofs, policy audits and production security hardening.
- Shared MCP registration management, multi-runner configuration transactions, quarantine and exceptional revocation handling.
- Durable unified event timeline, advanced reconnection/history reconciliation, persistent pending-input queues and sophisticated task inbox ACK/retention.
- Global Top-level YOLO coordination, native permission snapshot/restore and exceptional transition recovery.
- Predictive prewarming, warm pools, capacity/routing optimizations and polished multi-client experience.

Deferring functionality does **not** mean an unsafe integration can pretend its controls exist. Any test exposing native unrestricted permissions or running user-supplied tools needs explicit boundaries and must be described accurately.

## Stop-the-overengineering rule

Before opening another ADR, ask: **Does the team need this irreversible product/domain choice to finish the next runnable vertical slice?** If not, put it in a later issue or a test note; do not generate more speculative edge-case ADRs. Keep `CONTEXT.md` as a glossary and preserve prior accepted ADRs. Track implementation subtasks and genuine blockers in GitHub Issues.

## Settled implementation decision

**How the dsh WebUI selects and routes a runtime-owned conversation.** The WebUI uses its standard composer and Chat view with an external-runtime Agent handle registered beside the unchanged native dsh factory (ADR-0136, superseding ADR-0133). Hermes still runs its own loop; the handle maps native input, cancellation and presentation events. Durable native identity and a fail-closed history check protect reconnection; the display transcript is never replayed as canonical history. The Control Plane runs as a service inside the DSH host process, so the browser reaches it through the existing API Gateway and no separate port or origin policy is introduced. Unrestricted execution is scoped per session through the native per-session knobs, and a dsh child shares the user's Host process for now (ADR-0134). Hermes is one installation with one state area that pshermes drives through its `serve` backend (ADR-0135). Q104 (global YOLO vs. MCP restart quarantine) stays unresolved. Direct Pi-owned chat, originally classified post-MVP in #7, is now a local preview; it is not a completed delegation path or a claim of full dsh UI parity.
