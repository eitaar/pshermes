---
status: accepted
---

# Delegation uses linked child tasks instead of session handoff

When Hermes delegates work to dsh, the destination runs a distinct child task and returns its outcome to the originating session; the user does not automatically switch into a dsh conversation. We chose this over direct session handoff to preserve Hermes as the conversational coordinator while delegating implementation work to a specialized native runtime.

Task lifecycles, cancellation, retries, user visibility, and whether other runtime pairs are supported require further decisions.
