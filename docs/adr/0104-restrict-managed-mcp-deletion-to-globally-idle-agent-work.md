---
status: accepted
---

# Only delete an MCP registration when all managed AI jobs are inactive

pshermes rejects removal of a centrally managed MCP registration unless it can verify that **all** AI work managed by Pi, Hermes, and dsh has stopped: no active agent turn/inference, native tool call, delegated child task, or unresolved work that might still be executing. A conversational session may remain open but idle. This chooses a globally idle deletion boundary rather than mid-task MCP revocation, simplifying the cross-runtime lifecycle at the cost of waiting for all running work to finish before removing even one server.

The zero-work check and deletion must share an admission barrier: while the deletion is checked and staged, no new agent job may be admitted and race into the former configuration. If running status is unknown or cannot be verified, deletion is refused rather than assumed safe. Deletion is a user/admin configuration mutation, not an ordinary centrally approved agent tool action; its idle precondition holds whether the ordinary profile or Top-level YOLO is requested/active (ADR-0097). There is no automatic mass cancellation, deferred deletion queue, or promise that an idle process has already unloaded its MCP server.

After successful deletion, affected native runner clients may still hold old MCP configuration. Per ADRs 0077 and 0081, they remain restart-required and cannot receive new work until the user explicitly initiates a safe restart that applies the updated configuration. **Q104 remains open** on whether global YOLO changes this later quarantine/admission behavior; this ADR does not settle it. Previously accepted ADRs 0086 and 0088, which assumed deletion alongside still-active tasks, are superseded for ordinary managed deletion. Unauthorized out-of-band changes, emergency credential revocation, and native rollback after config write failure are separate contingencies.
