---
status: accepted
---

# Do not automatically retry child work with an unknown outcome

When a delegated child task loses its execution status and pshermes cannot establish whether it finished or applied side effects, mark its outcome as unknown rather than automatically rerunning it. A retry requires an explicit user decision after inspecting available state. This favors at-most-once initiation by pshermes over silent duplicate effects such as repeated edits or Git operations.

Cancellation, safe resumption through a native task identifier, and exactly how a retry is deduplicated remain open.
