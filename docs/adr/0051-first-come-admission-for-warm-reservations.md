---
status: accepted
---

# Allocate bounded speculative reservations in arrival order

When more than one parent requests a speculative warm reservation for a runner type whose configured capacity is limited, pshermes grants the next available reservation to the earliest eligible request without displacing an existing parent's reservation. Later demand may remain unprewarmed; actual authorized work can still start the selected runner cold on demand. This avoids a priority scheduler for speculative optimization at the expense of not favoring later requests that may be more important.

Atomic admission, simultaneous request ordering, cancellation of an unfulfilled reservation request, and whether to revisit rejected speculative demand after capacity is released remain open.
