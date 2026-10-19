---
status: accepted
---

# Child tasks survive closing the originating session

Closing a parent session does not automatically cancel its child tasks. The running child may continue and pshermes retains its outcome and relationship to the parent for later inspection when the session is reopened. This allows delegated work to complete independently without treating closing the conversation UI as a destructive execution command.

Children already active when their parent session closes may use eligible inherited grants within a configurable common post-close cap (ADRs 0114 and 0117). This does not create new grants or new child delegations. Closing versus deletion, outcome delivery, retention and explicit task cancellation remain separate concerns.

ADR-0129 distinguishes closure from permanent deletion: deleting the parent is disallowed while any child is active or its status cannot be verified, but simply closing still does not cancel the child.
