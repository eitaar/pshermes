---
status: accepted
---

# Prioritize a Hermes-to-dsh-and-Pi cross-harness MVP slice

The first pshermes implementation milestone is a **thin vertical slice with Hermes as the parent/coordination harness and dsh and Pi as distinct delegation targets**. The user explicitly clarified the earlier example: do **not** define dsh → Hermes or a user → dsh → Hermes chain as an MVP prerequisite. Hermes owns the originating conversation, and delegating to dsh or Pi starts a trackable child task rather than transferring ownership of the Hermes session (ADRs 0002 and 0007).

Minimum demonstration:

1. A local pshermes Control Plane runs embedded native adapters: Hermes via its TUI Gateway JSON-RPC, dsh through its internal integration, Pi through Pi RPC (ADRs 0061 and 0064; **no ACP**).
2. A Hermes parent can explicitly delegate one safe, concrete test task to dsh and another to Pi through an agent-facing delegation entry point. The target executes using its **own native agent loop**; neither the Control Plane nor Hermes imitates the target loop.
3. Each child has an identifiable task/state, a visible completion or failure outcome, and a returned result reference the Hermes parent can inspect without an automatic full-output dump into model context (ADR-0025).
4. A repeatable local smoke test demonstrates **both** Hermes → dsh and Hermes → Pi paths end-to-end, without central tool execution brokerage and without replacing native canonical conversation history.

This is a **priority and milestone decision**, not a supersession of the existing 131 domain ADRs. The first slice may defer sophisticated recovery, speculative prewarming, retention policies, complete unified timeline persistence, polished global YOLO transitions and other accepted advanced features; *deferred* does not mean rejected or abandoned. Do not add infrastructure solely to satisfy speculative error cases before observing a native integration need.

Native permission integration must be represented accurately. A narrow development/smoke-test environment may exercise only safe, explicitly configured tasks while the full central approval gates are still being implemented; it must never be promoted as a fully centrally enforced production configuration without the verified coverage and native restrictions required by ADRs 0069 and 0079. All tools and MCP calls still execute natively. Actual integration affordances, the specific agent-facing delegation API shape, initial frontend surface, and production readiness are later implementation decisions.
