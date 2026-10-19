---
status: accepted
---

# Prioritize a dsh WebUI → Hermes → dsh/Pi end-to-end MVP

The first implementation milestone is a **thin user-visible vertical slice**: the user interacts with a **Hermes-owned parent conversation from the existing dsh WebUI**, and Hermes delegates concrete child tasks to **dsh or Pi** through a minimal local pshermes Control Plane. This is the user's explicit refinement of Q132. The UI is an entry point and **must not run the dsh agent loop as a mandatory intermediate hop** on the way to Hermes. Hermes owns the parent session; dsh is also available separately as a child runtime. Delegation creates native-executed, linked child tasks rather than handing off ownership of the parent conversation (ADRs 0002 and 0007).

The MVP must demonstrate, starting in the **dsh WebUI**:

1. Choose or open a Hermes conversation and send a user message to Hermes through the pshermes Control Plane. Render its response or stream. The frontend integration may be a small dsh WebUI patch/extension or a compatible thin bridge; do **not** commit prematurely to a custom replacement UI or a specific unverified upstream API.
2. Hermes explicitly invokes an agent-facing delegation entry point to execute a small known-safe task using **Pi's native agent loop via Pi RPC**; the task has a tracked ID/status and an inspectable result.
3. Repeat delegation from the same kind of Hermes parent to **dsh's native internal execution interface**, without invoking dsh as the Hermes request router.
4. Return child status/result references to the Hermes parent and show useful progress or completion in the dsh WebUI; do not dump complete child transcripts into Hermes context automatically (ADR-0025).
5. A reproducible local smoke test exercises the complete paths **dsh WebUI → Hermes → Pi** and **dsh WebUI → Hermes → dsh**.

The Control Plane hosts thin embedded native adapters (ADR-0061): Hermes TUI Gateway JSON-RPC, Pi RPC and dsh internal integration, **not ACP** (ADR-0064). Each native runtime retains its own agent loop, tool/MCP execution and canonical conversation history; the Control Plane does not broker tool execution or recreate native AI loops.

**Simplification and implementation priority:** This ADR defines *what proves the MVP works*, not a requirement to build all accepted production architecture first. Start with only the frontend entry route, three minimal native adapters, explicit Hermes delegation, a small in-memory task/status tracker and result path, and a repeatable local integration test. Reuse native session, approval, streaming and lifecycle functions where they exist. Avoid speculative infrastructure for multi-file transaction replay, full event persistence, complicated recovery, speculative prewarming, and advanced global YOLO until real integration constraints or a later milestone require them. See `docs/MVP.md` for the concrete now/later split.

All ADRs 0001–0131 remain accepted domain decisions. **Deferred is not rejected or superseded.** A restricted local development demonstration may use small safe tasks, but it must not claim to provide full centrally enforced production approval or unrestricted safety guarantees until required native approval bridge coverage and fail-closed enforcement actually exist (ADRs 0069 and 0079). Q104, the effect of Top-level YOLO on MCP restart quarantine, remains expressly undecided. The exact way the existing dsh WebUI will be extended/routed is the next implementation decision.
