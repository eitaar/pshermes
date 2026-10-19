---
status: accepted
---

# Child tasks survive closing the originating session

Closing a parent session does not automatically cancel its child tasks. The running child may continue and pshermes retains its outcome and relationship to the parent for later inspection when the session is reopened. This allows delegated work to complete independently without treating closing the conversation UI as a destructive execution command.

Closing versus deleting a session, outcome delivery to a later-resumed parent, retention, and explicit task cancellation remain separate decisions.
