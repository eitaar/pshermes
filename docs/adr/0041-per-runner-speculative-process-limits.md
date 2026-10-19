---
status: accepted
---

# Bound speculative instances separately per runner type

pshermes enforces configurable per-runner prewarm instance limits (for example, one idle Pi candidate and one idle dsh candidate) instead of requiring a single global resource-budget scheduler. This keeps limits comprehensible and straightforward to enforce for the local-only initial design. The limits govern speculative idle capacity, not whether a real user-authorized task can ever create an additional process.

Exact defaults, allocation and launch behavior when an exclusive instance is busy, and handling overall machine resource pressure remain to be specified. The exclusive-leasing policy in ADR-0038 applies regardless of the cap.
