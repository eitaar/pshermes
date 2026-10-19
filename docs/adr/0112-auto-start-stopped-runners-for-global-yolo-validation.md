---
status: accepted
---

# Start stopped managed native harnesses for all-or-nothing YOLO validation

When the local user requests Top-level YOLO and one or more installed/managed Pi, Hermes, or dsh harnesses are stopped, pshermes starts those runners in an idle, non-working state so the adapter can apply and verify each harness's native unrestricted permission mode. This removes the requirement for manually opening three CLIs before enabling a pshermes-wide profile while retaining the all-or-nothing active-state contract (ADR-0099). Startup must complete the native readiness handshake before that runner counts as validated.

Validation startup does not automatically resume an old conversation, infer a pending turn, begin inference, or dispatch a child task. If a native runner cannot launch or verify its mode, the global activation fails and any partially applied transition is rolled back under ADR-0102; the user sees a clear failure rather than a deceptively successful ON indication.

The native products' existing YOLO mode and controls should be reused directly rather than duplicating a permission engine for Top-level YOLO. pshermes' necessary responsibilities are coordination, minimal support/status checks, snapshot/restore and consistent UI state—not new native approval implementations. Which stopped runner processes are retained after unsuccessful validation and how speculative prewarming interacts with validation startup remain open.
