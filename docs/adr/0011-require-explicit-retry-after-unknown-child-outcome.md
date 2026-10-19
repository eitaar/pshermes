---
status: accepted
---

# Do not automatically retry child work with an unknown outcome

When a delegated child task loses its execution status and pshermes cannot establish whether it finished or applied side effects, mark its outcome as unknown rather than automatically rerunning it. A retry requires an explicit user decision after inspecting available state. This favors at-most-once initiation by pshermes over silent duplicate effects such as repeated edits or Git operations.

Task-result notifications are not treated as consumed merely upon delivery: parent acknowledgment is explicit (ADR-0118). This does not authorize retrying a task with unknown effects. Cancellation, safe resumption through a native task identifier, and how an explicit retry is deduplicated remain open.
