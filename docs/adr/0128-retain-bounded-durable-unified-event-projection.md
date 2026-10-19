---
status: accepted
---

# Keep a bounded durable cache of unified UI events

pshermes stores a local, redacted, size- and age-bounded Unified Event Projection so recent Pi, Hermes, dsh and Control Plane activity remains inspectable after a restart. This is a **display cache**, not an authoritative event log, canonical conversation transcript or proof of exactly-once execution. Native runtimes continue owning their own conversation histories (ADR-0001); projection reconciliation still applies (ADRs 0022, 0037 and 0113).

Storage may be a simple local database/table of normalized events; do not build a separate event-sourcing engine or duplicate full native payloads by default. Cache eviction may create labelled history gaps but must not affect durable Child Task Inbox results. Concrete retention and size defaults, schema, redaction and deduplication remain open.
