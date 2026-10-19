---
status: accepted
---

# Apply idle TTL and prediction to reclaim speculative runners

A locally prewarmed but unused runner may be released without routine user notification when its idle duration and predicted future usefulness indicate that keeping it ready is no longer worthwhile. This combines a deterministic idle TTL with adaptive decisions driven by the same configurable prediction system used for prewarming; TTL-only behavior is too insensitive to ongoing conversation, while prediction-only behavior risks unlimited idle processes. A runner with active sessions, child tasks, or required parent liveness is never evicted merely because prewarm demand falls.

Whether TTL is a minimum grace period, maximum bound, or conditional threshold, how to handle memory pressure, and hysteresis against repeated start/stop cycles are unsettled.
