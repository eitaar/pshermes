---
status: accepted
---

# Normalize runner events while preserving useful native event details

pshermes adapters convert native runner streams into a common event vocabulary for session messages, progress, and tool activity while retaining the original native event payload where necessary. This allows one UI and task/event projection pipeline to render Hermes, Pi, and dsh consistently, without discarding runner-specific information needed for debugging or future features. The alternative of forwarding only native events would require every consumer to understand each runner's event dialect; normalization instead introduces translation effort and schema evolution.

Normalized runner events and Control Plane lifecycle/delegation events feed a unified, non-authoritative projection (ADR-0113). Mandatory event categories, correlation fields, deduplication and schema remain open for elaboration, but unified projection scope is settled. Native event content is ordinarily transient; debug mode can retain it (ADR-0062). The primary unified UI sorts by event timestamps while preserving uncertainty across sources (ADR-0116). Secret redaction, bounded debug retention, event clock skew and versioning remain open. Native conversation history stays canonical and takes precedence during reconciliation (ADR-0001 and ADR-0037).
