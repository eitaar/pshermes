---
status: accepted
---

# Require approval to delegate a child task outside the parent's authorized workspaces

A parent runner may delegate work to a child workspace already covered by its authorized workspace scope. If the delegated child's target workspace falls outside that scope, the Control Plane requests explicit user approval before starting the child execution. This preserves cross-project delegation while stopping arbitrary reassignment of the child working directory from silently expanding the parent's authority.

The approval of a new child workspace is an explicit decision about the delegated work's allowed location, not an unlimited inherited tool grant. The child's ordinary-file auto-approval rules subsequently use its assigned working directory (ADR-0083), while inherited session grants are separately checked for scope (ADR-0072) and all applicable explicit denials still prevail (ADR-0019). In the ordinary approval profile, rejected, expired or unreachable approval prevents starting that unauthorized delegation;  the Control Plane must not spawn the child first and ask later. Once approved, the same parent session may reuse its authorization for later child delegations into the same identified target workspace while the scoped grant remains valid (ADR-0090). The grant does not automatically cover adjacent, descendant or aliased workspaces until identity rules are specified. The pshermes central approval requirement for cross-workspace delegation is suspended in active Top-level YOLO (ADR-0097), but destination workspace existence and native task routing still require valid configuration. Workspace identity canonicalization, permission revocation, and out-of-scope file effects remain open.
