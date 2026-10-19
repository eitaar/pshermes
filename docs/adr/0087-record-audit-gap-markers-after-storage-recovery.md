---
status: accepted
---

# Mark audit history gaps after storage recovers instead of buffering all decisions

If the central approval audit log cannot write, pshermes continues with verified approval enforcement in degraded audit mode (ADR-0078), without assuming every audit record is buffered for later replay. Once durable storage works again, it writes a gap marker for the interval in which one or more decisions might have lacked durable records. The record may use approximate boundaries if the exact outage interval cannot be established, and must not imply the missing details were reconstructed.

This choice keeps memory and recovery complexity low at the price of permanently missing fine-grained decision history. It does not excuse silently missing audit coverage: the degraded condition must be visible, the recovered log explicitly indicates incompleteness, and no absent record is fabricated as an approval. Exact detection/recovery markers, session-local UI disclosure, alerting, retention and log integrity verification remain open.
