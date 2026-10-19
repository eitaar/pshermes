---
status: accepted
---

# Pin model-to-harness mapping to each originating session

When a parent session begins, pshermes captures its Model–Harness Lookup Table assignments. Subsequent speculative preparations and new child delegations initiated by that session use those pinned assignments, rather than silently adopting changes to the global mapping mid-conversation. A newly started parent session can pick up updated mappings. This makes task delegation predictable across a long conversation, at the cost of delaying configuration changes for existing sessions.

This does not change the originating session's bound runtime or stop any running child task. Explicit one-off target override, pinned-map serialization across restarts, and the behavior of removed or unavailable harnesses remain to be designed.
