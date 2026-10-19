---
status: accepted
---

# Block permanent parent deletion while any child may still be running

pshermes refuses permanent parent-session deletion when an associated child is actively executing or cannot be confirmed inactive. This maintains delegation identity and task-result recovery without introducing orphan-task ownership infrastructure. This is distinct from simply **closing** a parent: under ADR-0018, the session may close while the child continues.

The user may wait for child completion or request cancellation through the native runner; an unconfirmed stop is not sufficient to permit deletion. Existing unknown-outcome and reattachment rules (ADRs 0011 and 0017) still apply, with no automated retry. Handling remaining inbox results and what permanent deletion means for native session history after children finish remain open.
