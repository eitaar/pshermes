---
status: accepted
---

# Use one configurable hard cap for inherited grants after parent session closure

All child tasks already active when their originating parent session closes use the same configurable post-closure maximum for reusing existing matching parent-origin approval grants. The effective authority ends at the earlier of this continuation deadline or the original grant's own expiration. This avoids storing a separate post-close lifetime on every grant, choosing a simpler, predictable policy over per-grant continuation settings.

The hard cap is finite, begins when parent closure is recorded, and is not prolonged by merely keeping the child running, another child starting, or an explicit denial later being lifted. Grants retain their original tool/action/resource constraints and revocation semantics (ADRs 0114, 0019, 0094); centrally managed policy Deny still wins in the ordinary profile. A Control Plane restart expires all grants regardless of remaining cap duration.

Reopening the same parent session does not reset, renew, or relax a running child's post-closure deadline (ADR-0121). The initial common default hard cap is now **30 minutes**, user-configurable and always limited by the earlier original grant expiry (ADR-0127). How to persist configuration, handle closure/reopening races and explicit revocation propagation remain open.
