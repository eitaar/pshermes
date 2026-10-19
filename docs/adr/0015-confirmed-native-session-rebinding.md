---
status: accepted
---

# Rebind native session mappings only after explicit confirmation

pshermes keeps its existing Global Session ID when a runtime's Native Session ID is missing or changes. It may offer plausible replacement native sessions, but must ask the user to confirm the exact association before updating the mapping. This avoids attaching a stable global identity to the wrong history, which would be difficult to detect or undo after subsequent work.

Candidate discovery, criteria for proving a match, and behavior when no candidate exists remain implementation questions. Until confirmation, the mapping is unresolved. After lazy reconnection, new user turns remain blocked until mapping validation and native history reconciliation are complete (ADR-0119); no guessed candidate can receive the user's new turn.

The verified native correlation in ADR-0130 recovers message *delivery status*, never a missing session mapping; rebinding still needs confirmation.
