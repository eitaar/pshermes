---
status: accepted
---

# Show cached sessions read-only and resume through the owning runtime

When an agent runtime becomes unavailable, pshermes may keep showing an already-observed session as a read-only cached view, without treating that view as canonical history or accepting new messages for the unavailable session. When the runtime is available again, pshermes resumes through the runtime's own native session mechanism. This favors accurate continuation over reconstructing opaque agent state from partial transcripts.

Cache persistence, freshness indicators, whether an unavailable runtime can be restarted automatically, and recovery failure handling remain open.
