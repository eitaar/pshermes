---
status: accepted
---

# Do not renew detached-child approval expiry when a parent session is reopened

Once a parent session closes and a previously active child's bounded inherited-grant continuation starts, reopening the same parent conversation does not reset or extend that child's post-close deadline. The grant expires at the earlier of its original expiry or the closure-derived cap, even if the UI/native session becomes active again. This avoids making security lifetime depend on repeated closing and reopening while trading away automatic reactivation convenience.

Reopening may permit separately authorized fresh approvals under the ordinary policy, but cannot silently renew the existing detached continuation or override any explicit Deny. Control Plane restart continues to invalidate session-origin grants outright (ADR-0094). The configurable hard cap remains governed by ADR-0117; the default is 30 minutes unless explicitly configured otherwise (ADR-0127). Multiple close/reopen cycles, grant revocation propagation and state-correlation semantics require further detail.
