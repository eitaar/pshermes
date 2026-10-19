---
status: accepted
---

# Require a stable conversational capability profile for chat adapters

A runner used to host an interactive pshermes chat must implement a fixed chat capability profile on top of the universal lifecycle-only adapter core. This profile covers native session creation, submitting user messages, retrieving authoritative history, and emitting streaming events; session resume behavior must be represented explicitly and compatibly with the native runtime. A fixed profile prioritizes a consistent user-facing conversation contract over accepting partially capable chat backends through client-specific profiles.

This does not turn these APIs into mandatory functions for task-only runners or replace any native agent loop. The exact signatures, whether native resume is mandatory for all interactive chat roles, and compatibility degradation after an API failure are not yet settled.
