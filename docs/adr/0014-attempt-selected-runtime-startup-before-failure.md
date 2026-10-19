---
status: accepted
---

# Attempt selected runtime startup, then fail without substitution

When a user starts a session, pshermes attempts to start the selected local runtime if needed. If startup keeps failing, pshermes reports the failure and stops that start attempt; it neither automatically runs the request on another runtime nor proposes a replacement in this failure flow. This maintains the user's choice of runtime even though Hybrid Routing may suggest an initial default before a session is established.

Retry limits, startup readiness checks, and whether a separately initiated new session can use a different runtime are distinct matters; this ADR does not prohibit manual selection during a new start.
