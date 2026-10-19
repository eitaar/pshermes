---
status: accepted
---

# Retain acknowledged task results within both age and storage limits

Acknowledged Child Task Inbox results retain their full content for a configurable period **and** under a configurable overall storage quota, instead of being governed only by time-based expiry. When pressure requires reclamation, pshermes evicts the oldest eligible **acknowledged** results first. This preserves useful recent task output while bounding local storage consumption, at the cost of some handled results being purged before their normal retention period.

A result is eligible for this cleanup only after the originating parent runtime explicitly acknowledges that exact task result (ADR-0118). Unacknowledged entries must not be marked handled or silently evicted simply to satisfy the acknowledged-result quota; when unacknowledged content dominates available storage, pshermes must surface that constraint rather than pretend all results remain durably stored. Native conversation history retains its independent authority (ADR-0001), and Inbox retention never edits a native transcript.

Precise time and byte defaults, whether quota applies to metadata/attachments, backpressure or alerts upon exhaustion, sensitive-result removal, and cleanup under concurrent ACK are still open.

ADR-0128's projection cache is distinct from the Task Inbox: evicting timeline entries does not delete unacknowledged task results.
