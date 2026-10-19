---
status: accepted
---

# Show cached sessions read-only and resume through the owning runtime

When an agent runtime becomes unavailable, pshermes may keep showing an already-observed session as a read-only cached view, without treating that view as canonical history or accepting new messages for the unavailable session. When the runtime is available again, pshermes resumes through the runtime's own native session mechanism. This favors accurate continuation over reconstructing opaque agent state from partial transcripts.

After Control Plane restart, pshermes reconnects native sessions only on demand (ADR-0115); cached read-only views may be shown first. Cache persistence, freshness indicators, whether unavailable runners may be started for an accessed session, and reconnection failure handling remain open.
