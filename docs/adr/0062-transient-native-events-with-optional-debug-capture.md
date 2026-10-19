---
status: accepted
---

# Keep native event payloads transient except when debug capture is enabled

In normal operation, Runner Adapters use native event payloads only while translating them into pshermes' normalized event stream; they do not persist the raw native payload alongside every normalized event. When the user explicitly enables debug mode, the system may retain the native event payloads for diagnostics. This reduces storage, duplicate sensitive data, and routine retention overhead, while retaining deeper investigations as an opt-in option.

Enabling debug capture is not permission to persist secrets: sensitive fields should be redacted, and raw capture needs storage quotas and a deletion policy. Exactly when capture starts and stops, storage duration, permitted data fields, and whether the same capture format can replay native events are still to be decided. Native conversation history remains authoritative regardless of debug capture.
