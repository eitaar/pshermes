---
status: accepted
---

# Fail the new request if an additional busy-runner instance cannot start

When the selected runner is already busy and another authorized task arrives, pshermes attempts to start a separate local process (ADR-0045). If that additional process cannot start or reach the required readiness state, the new request receives an explicit startup failure; pshermes does not automatically queue it behind existing work or switch to a different runner. This prioritizes prompt, predictable failure reporting over implicit delayed execution.

The existing active task is unaffected. Detecting a launch failure, bounded startup attempts, and presenting retry or diagnostic guidance remain open. A user's later explicit retry is separate from automatic retry of an unknown in-flight child outcome (ADR-0011).
