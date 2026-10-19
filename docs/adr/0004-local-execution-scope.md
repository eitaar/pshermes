---
status: accepted
---

# Keep the initial design focused on local execution

For the current pshermes design, the client, Control Plane, and agent runtimes are treated as processes within the same local machine environment. This intentionally narrows the initial integration surface so that native runtime behavior, session continuity, delegation, and tool permission boundaries can be designed and validated before introducing unrelated deployment concerns.

This is a scope boundary for the current design rather than a permanent prohibition on future architectures.