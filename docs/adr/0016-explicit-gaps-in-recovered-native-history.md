---
status: accepted
---

# Make recovered history gaps visible without merging the cache

Native History remains canonical after recovery. If an earlier Cached Session View contained material that the current native record no longer supplies, pshermes marks the missing interval and can show that cached material separately as non-authoritative reference. It never silently splices cached events back into the runtime's conversation. This preserves provenance while retaining useful evidence for the user.

The gap-detection algorithm, whether and how older cached material is retained, and UX presentation remain open.
