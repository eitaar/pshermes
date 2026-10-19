---
status: accepted
---

# Reclaim idle prewarm reservations when their parent exits

If the originating parent runtime exits, pshermes releases its unused speculative warm reservations immediately rather than retaining them until their normal idle TTL. This saves local resources and returns scarce per-runner warm capacity to other parents. It can increase cold-start delay if the parent resumes soon afterward, but avoids orphaned speculative processes when an agent terminates unexpectedly.

This is reclamation of idle speculative resources, not cancellation of actual delegated work: child tasks already running continue under ADR-0018. UI close versus parent session close versus true parent process exit, liveness detection, and a narrow race between exit and task assignment require additional specification.
