---
status: accepted
---

# Allow a parent agent to release speculative runners through an explicit tool

The originating agent runtime can explicitly request release of a no-longer-useful speculative runner through an agent-visible tool, rather than requiring a runtime-specific extension event. This gives a parent such as Hermes control over when predicted demand has passed and keeps pshermes' native agent-loop integration limited to an ordinary tool interface. The downside is that the parent must decide to invoke the tool; missed calls fall back to the idle TTL bound in ADR-0039.

The tool requests release rather than terminating a process unconditionally. The Control Plane must preserve runner leases held by active work, other parents' ownership, and the child-task survival rule. Specific tool inputs, attribution, and behavior if the parent exits without invoking it remain open.

Round 10 clarification (ADR-0047): the parent-facing release tool releases only the caller's own speculative reservation. It cannot reclaim another parent's reserved idle instance or an instance leased to active work.
