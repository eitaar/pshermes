---
status: accepted
---

# Use one configurable hard cap for inherited grants after parent session closure

All child tasks already active when their originating parent session closes use the same configurable post-closure maximum for reusing existing matching parent-origin approval grants. The effective authority ends at the earlier of this continuation deadline or the original grant's own expiration. This avoids storing a separate post-close lifetime on every grant, choosing a simpler, predictable policy over per-grant continuation settings.

The hard cap is finite, begins when parent closure is recorded, and is not prolonged by merely keeping the child running, another child starting, or an explicit denial later being lifted. Grants retain their original tool/action/resource constraints and revocation semantics (ADRs 0114, 0019, 0094); centrally managed policy Deny still wins in the ordinary profile. A Control Plane restart expires all grants regardless of remaining cap duration.

Thirty minutes was offered as an example default in the interview, not an independently confirmed fixed requirement; the final default, whether users configure the cap globally or per parent, and handling closure/reopening races remain open.
