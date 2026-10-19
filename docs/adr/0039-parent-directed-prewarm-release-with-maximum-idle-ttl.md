---
status: accepted
---

# Let the parent runtime direct early prewarm release, with maximum idle TTL as a safety bound

Prewarming is decided by the optional Control Plane predictor, but retiring a no-longer-useful speculative runner is initiated by its originating parent agent runtime (for example, Hermes). After the selected runner is warm, pshermes does not spend additional predictor calls to infer when to stop it. A configured maximum idle TTL remains a non-predictive upper bound for unused speculative processes that would otherwise remain warm indefinitely; the parent may direct an earlier release. This replaces the earlier prediction-driven eviction choice in ADR-0031.

Release is a request subject to pshermes' ownership and liveness checks, not permission to terminate an active task, another parent's lease, or a native session in use. If a parent closes while a child task runs, the child still survives under ADR-0018. The parent emits a release request through an explicit agent tool (ADR-0042). Parent-reserved warm pool ownership is settled in ADR-0047: a release request concerns the requesting parent's own reservation. Unexpected parent exit reclaims its unused warm reservations under ADR-0052; TTL refresh and failure to detect an exit remain to be resolved.
