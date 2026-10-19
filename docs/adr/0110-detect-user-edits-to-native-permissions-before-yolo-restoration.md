---
status: accepted
---

# Detect and resolve Native permission setting conflicts before restoring a YOLO snapshot

When Top-level YOLO is disabled or must roll back, pshermes checks whether the native runner permission settings were changed outside pshermes since its prior snapshot/mode update. If a conflicting edit exists, it asks the local user to resolve the conflict rather than automatically overwriting that edit with the old snapshot (ADR-0107). This protects hand-edited Hermes, dsh, or Pi configuration and accepts occasional restoration friction instead of treating native settings as disposable.

While a setting conflict is unresolved, the Control Plane must not claim every runner has restored its former profile or release new jobs into an unverified mixed mode (ADRs 0099 and 0102). Only relevant permission-controlled values should be compared; unrelated native user settings are left intact. Conflict decisions must be explicit and attributable to the user, not agent-generated commands or model messages. Versioning, secure storage, file watchers, CLI prompt ergonomics, and programmatically distinguishable user edits remain open.
