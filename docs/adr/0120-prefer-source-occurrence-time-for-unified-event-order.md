---
status: accepted
---

# Prefer native event occurrence time for chronological UI ordering

The unified event timeline sorts primarily by an event's reported occurrence timestamp from its Pi, Hermes, dsh or Control Plane source, rather than the timestamp at which pshermes happened to receive the event. When a native event omits a usable occurrence timestamp, pshermes falls back to receipt time and clearly marks the timestamp's origin. This gives a more faithful account of delayed progress while accepting clock-skew and out-of-order presentation risks.

Display order is approximate across sources and must not be treated as proof of causation, precise distributed sequencing or exactly-once execution (ADRs 0113 and 0116). Source identity and native per-source ordering metadata remain available when provided; a timestamp fallback is never presented as confirmed occurrence time. Late-arriving events are inserted at their occurrence-time location in the visible timeline instead of simply appended (ADR-0126). Clock normalization, invalid or future timestamps, stable in-source ordering and event deduplication remain to be defined.
