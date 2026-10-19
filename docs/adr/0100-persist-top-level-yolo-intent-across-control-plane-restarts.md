---
status: accepted
---

# Persist the user's global YOLO enablement choice across restarts

Once the user explicitly selects Top-level YOLO, pshermes retains that user-selected global profile preference over Control Plane restarts rather than resetting to the ordinary profile each time. This supports long-running autonomous local workflows at the cost of a more persistent unrestricted-execution posture. Turning the mode off must clear the stored preference. It is distinct from expired per-session grants and pending approvals, which still expire on restart (ADRs 0094 and 0075).

Persisted preference is **requested state**, not proof of effective native state. On restart, the Control Plane must recheck the all-or-nothing activation requirement (ADR-0099) before presenting global YOLO as active or starting work under that promise; it must not silently treat one unconverted runner as unrestricted. If compatibility or restoration fails, the UI must distinguish "YOLO requested, not active" from "YOLO active". An agent cannot enable the mode on its own; initial activation requires a deliberate human-controlled UI/CLI action (ADR-0103). A multi-runner failure rolls back effective native settings (ADR-0102), even where requested global intent remains stored. Failure to restore and verify unrestricted mode on any required harness blocks all new managed AI work while the persistent preference remains requested but inactive (ADR-0106); there is no automatic ordinary-mode work fallback. Queueing versus refusal, manual repairs, and whether to re-confirm an old request after certain changes remain open.
