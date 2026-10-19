---
status: accepted
---

# Normalize runner events while preserving useful native event details

pshermes adapters convert native runner streams into a common event vocabulary for session messages, progress, and tool activity while retaining the original native event payload where necessary. This allows one UI and task/event projection pipeline to render Hermes, Pi, and dsh consistently, without discarding runner-specific information needed for debugging or future features. The alternative of forwarding only native events would require every consumer to understand each runner's event dialect; normalization instead introduces translation effort and schema evolution.

The normalized schema and mandatory Essential Event categories remain open (Q65). Native event content is ordinarily transient; debug mode can retain it (ADR-0062). Secret redaction, bounded debug retention, ordering, and event versioning remain open. Native conversation history stays canonical and takes precedence during reconciliation (ADR-0001 and ADR-0037).
