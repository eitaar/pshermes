---
status: accepted
---

# Default the post-parent-close inherited grant cap to thirty minutes

The shared configurable post-parent-session-closure lifetime limit for already-running child tasks defaults to **30 minutes**. After the parent closes, a child may reuse a previously approved and matching inherited grant only until the earlier of (1) the original grant's expiration and (2) thirty minutes after closure, unless the user has explicitly configured a different finite common cap. This chooses a useful medium-length default over ten minutes while still limiting detached authority.

Reopening the parent session never refreshes or extends the closure-derived deadline (ADR-0121), and neither running longer nor waiting for approval can extend the original grant's tool/action/resource permissions (ADRs 0114 and 0117). Central/native explicit denies and revocations still prevail in the ordinary profile (ADR-0019). Control Plane restart still invalidates all session grants immediately (ADR-0094), even before thirty minutes pass. The Top-level YOLO profile has separate central-policy semantics and is not enabled by this limit.

Configuration persistence, monotonic-vs-wall-clock deadline tracking, closure races, and propagation of explicit grant revocation remain open.
