---
status: accepted
---

# Retain bounded non-authoritative cached history snapshots

pshermes keeps prior session projections as separately identified, non-authoritative snapshots with retention limits, rather than keeping only the current display cache. This supports investigating history gaps while preserving native history as the source of truth. Historical cached data must not be inserted into the runner's canonical transcript during reconciliation.

The snapshot frequency, byte limits, age limits, and privacy-sensitive deletion policy remain to be defined.
