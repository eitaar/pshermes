---
status: accepted
---

# Child tasks survive closing the originating session

Closing a parent session does not automatically cancel its child tasks. The running child may continue and pshermes retains its outcome and relationship to the parent for later inspection when the session is reopened. This allows delegated work to complete independently without treating closing the conversation UI as a destructive execution command.

Children already active when their parent session closes may use eligible inherited grants for a finite post-close period (ADR-0114). This does not create new grants or new child delegations. Closing versus deletion, outcome delivery, retention and explicit task cancellation remain separate concerns.
