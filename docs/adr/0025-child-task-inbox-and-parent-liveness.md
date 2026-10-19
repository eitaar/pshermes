---
status: accepted
---

# Retain child results in an inbox and keep a live parent runner active while children run

Child-task progress and outcomes are preserved in an inbox; the originating session receives notifications or references rather than automatically injecting the full results into its model context. Consumption of detailed output is explicit. Under normal operation, pshermes keeps the parent runner process available while its child tasks execute so that coordination and later result handling remain seamless.

If the user explicitly closes a parent session, ADR-0018 still allows the child to finish without canceling it: this does not mean pshermes must preserve a deliberately closed parent process forever. Delivery or notification alone is not consumption: the originating parent runtime must explicitly acknowledge the identified result before pshermes marks it handled (ADR-0118). ACKed results retain their content for a bounded period rather than being compacted immediately (ADR-0122). ACKed-result retention is governed by configurable time and total storage limits (ADR-0124); cleanup does not falsely acknowledge unhandled results. Completion notification triggers, process ownership, exact quota/retention defaults and acknowledgment retry/deduplication remain open.

ADR-0129 blocks permanent deletion of a parent with running or unknown-state children. ADR-0128's durable timeline cache is not a substitute for the Task Inbox.
