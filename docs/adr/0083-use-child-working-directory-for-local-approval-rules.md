---
status: accepted
---

# Evaluate a delegated child against its own working directory

For ordinary workspace-confined file operations, pshermes evaluates a delegated child task relative to that child's assigned working directory, not the originating parent's working directory. For example, a Hermes parent working in project A may delegate a Pi child assigned to project B, and file operations verified within B are assessed as local to the child. This enables legitimate cross-project delegation without defining every child file operation as outside the parent workspace.

The child working directory is a context for deterministic policy classification, not a grant inherited from the parent (ADR-0072), and cannot defeat explicit denials or independently restricted resource scopes. Critically, whether and how delegation to a different workspace itself requires authorization remains open: a parent must not be assumed to gain unrestricted filesystem access simply by asserting an arbitrary child cwd. Workspace canonicalization, symlink handling and security boundaries remain to be designed.
