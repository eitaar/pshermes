---
status: accepted
---

# Treat a runner as ready only after native protocol initialization succeeds

For local runner startup and speculative prewarming, successfully spawning the process is not sufficient to report Ready. The adapter must establish the required native API or transport connection and complete an initialization/handshake confirming that the runner can accept the intended operation; only then may the supervisor expose a protocol-ready runner for work. This avoids false readiness and immediate failure on first delegation at the cost of a slower ready transition and more precise startup error reporting.

Process-alive may be tracked as an internal intermediate observation, but it must not be confused with Ready. Detailed handshake operations, deadlines, retry policy, and treatment of a runner whose protocol connection later degrades remain to be specified.
