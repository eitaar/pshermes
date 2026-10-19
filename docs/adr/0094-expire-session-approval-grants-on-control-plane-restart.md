---
status: accepted
---

# Expire session approval grants on every Control Plane restart

Session-scoped approval grants are held only for the current Control Plane lifetime; after pshermes restarts, they are not restored as live permissions, even where Pi, Hermes, or dsh can resume an existing native conversation session. This avoids complicated cross-process authorization recovery at the cost of needing new user approvals for repeat protected operations. Both tool-action grants and grants to delegate into a previously unauthorized workspace follow this rule (ADRs 0067 and 0090).

This differs from the pending-request invalidation in ADR-0075: past accepted grants and unanswered prompts both become unusable, but they have different states and audit outcomes. Persistent audit records (ADR-0074) may still record old decisions but are not a source of restored authority. Persistent global Top-level YOLO intent (ADR-0100) is not a restored session approval grant: it is a distinct user-selected execution profile. The separate exception allowing grants until the shorter of their original expiry or configured post-parent-close cap for already-active children (ADRs 0114 and 0117) applies only during the same Control Plane lifetime: a restart still invalidates all session-origin permissions. No new native-runtime approvals are created.
