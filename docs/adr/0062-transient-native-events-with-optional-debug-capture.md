---
status: accepted
---

# Keep native event payloads transient except when debug capture is enabled

In normal operation, Runner Adapters use native event payloads only while translating them into pshermes' normalized event stream; they do not persist the raw native payload alongside every normalized event. When the user explicitly enables debug mode, the system may retain the native event payloads for diagnostics. This reduces storage, duplicate sensitive data, and routine retention overhead, while retaining deeper investigations as an opt-in option.

With explicit debug capture enabled, sanitized native event data is written to bounded local disk logs (ADR-0065). Debug mode never authorizes persistence of unredacted secrets: quota, retention, and deletion controls are required. Exact log size, lifetime, captured fields and replay suitability remain open. Native conversation history remains authoritative regardless of debug capture.
