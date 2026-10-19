---
status: accepted
---

# Reconcile session views from the runtime's canonical history

When an unavailable runtime returns, pshermes fetches its native history and updates the cached session view from that authoritative source. Cached content must not be merged into or used to override canonical runtime history. This preserves the boundary established in ADR-0001 and avoids inventing messages or ordering when local projections disagree.

A missing native session, incomplete history, and explicit gap presentation are not yet fully specified.
