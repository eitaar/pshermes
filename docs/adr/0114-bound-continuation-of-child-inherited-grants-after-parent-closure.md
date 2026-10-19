---
status: accepted
---

# Let active detached children reuse existing grants for a bounded interval

If a parent session closes while a delegated child is already active, that child may continue using an existing inherited approval grant for a **finite bounded post-close interval**, rather than having the grant revoked immediately. This supports independently running delegated work (ADR-0018), while restricting the period of additional authority once the parent is no longer active.

Only the children already running at closure are eligible. Scope remains the approved tool, action, resource and runner restrictions; effective validity ends at the earlier of the original grant expiry and the post-close continuation deadline. A grant is not issued anew, cannot start a new child, does not grant additional workspace delegation, and never overrides an explicit native or central Deny (ADRs 0019, 0072 and 0090). Native tool effects already started cannot be retroactively undone. A pending Ask does not become an approval by virtue of parent closure.

A Control Plane restart still invalidates the grant under ADR-0094, including for detached children; persistent audit decisions are not reconstructed into live permissions. A single configurable default hard cap applies to post-close inherited grant reuse (ADR-0117), bounded again by the original grant's expiry. The configured post-close cap now defaults to 30 minutes (ADR-0127); it never extends the earlier original grant expiry. Reopening the parent conversation does not restart or extend the already-running child's post-closure grant deadline (ADR-0121). Explicit revocation propagation and native-child matching remain open.
