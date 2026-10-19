---
status: accepted
---

# Evaluate a delegated child against its own working directory

For ordinary workspace-confined file operations, pshermes evaluates a delegated child task relative to that child's assigned working directory, not the originating parent's working directory. For example, a Hermes parent working in project A may delegate a Pi child assigned to project B, and file operations verified within B are assessed as local to the child. This enables legitimate cross-project delegation without defining every child file operation as outside the parent workspace.

The child working directory is a context for deterministic policy classification, not a grant inherited from the parent (ADR-0072), and cannot defeat explicit denials or independently restricted resource scopes. Delegating to a child workspace outside the parent's authorized workspace scope requires an explicit authorization at delegation time (ADR-0084). A parent cannot gain unrestricted file access merely by choosing an arbitrary child cwd. Workspace canonicalization, symlink handling, and preventing indirect access outside the authorized child boundary remain to be designed.
