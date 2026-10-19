---
status: accepted
---

# Route new sessions with defaults and manual overrides, then keep runtime affinity

For each new session, pshermes chooses an agent runtime using a default informed by the task, while allowing the user to override the selection. Once established, the session remains owned by that runtime. This balances convenience against predictability without attempting to migrate active agent state between independent loops.

The exact classification signals, fallback selection when a runtime is unavailable, and whether the choice is made before or after the first input are not yet specified.
