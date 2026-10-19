---
status: accepted
---

# Block new managed AI work when persisted global YOLO cannot be restored on every harness

If pshermes restarts with stored Top-level YOLO intent but one or more required Pi, Hermes, or dsh integrations cannot start or confirm the unrestricted mode, pshermes does not accept new managed AI jobs. It explicitly reports “YOLO requested / inactive” and does not silently run those jobs under the ordinary approval profile. This preserves the all-or-nothing user expectation from ADR-0099 at the cost of availability until recovery.

No pending agent message may become authorized simply because its target runner individually entered YOLO. Previously issued session grants remain invalid after restart under ADR-0094, independent of the persisted mode request. Native processes still alive from before the Control Plane restart must be reconciled rather than assumed switched or idle; pshermes must not claim a global safety guarantee about processes beyond its known control.

At startup, stopped required harnesses may be launched for validation only, without starting jobs (ADR-0112). If any fails, the global requested-but-inactive block remains. Recovery UX, whether inbound turns are rejected or queued while blocked, repair of a failed native runner, and rollback of partially restored modes remain open.
