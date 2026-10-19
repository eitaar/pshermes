---
status: accepted
---

# Retain completed child result content after explicit acknowledgment

A child-task result remains in the Task Inbox with its full output content for a bounded period after the parent runtime explicitly acknowledges that exact result, instead of discarding the content immediately and keeping only a receipt marker. This supports later investigation, review and parent recovery at the cost of local storage and retention management.

The result changes from awaiting-ACK to handled/retained only after the explicit identity-bound acknowledgment defined in ADR-0118. Duplicate delivery or duplicate acknowledgment does not re-run the task, clear unrelated entries or extend retention indefinitely. Native session history remains authoritative for its own conversation; the Inbox is a separate durable child-result record (ADRs 0001 and 0025).

Acknowledged results are retained subject to **both** a configurable retention age and an overall local storage quota (ADR-0124); when quota cleanup is needed, oldest acknowledged results are evicted first. The unacknowledged result state is not silently transformed into acknowledged or deleted merely to reclaim storage. Exact limits, quota backpressure, privacy-aware deletion, acknowledgment retry correlation and oversized/sensitive outputs remain undecided.
