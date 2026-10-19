---
status: accepted
---

# Reattach to existing child execution when its outcome is unknown

When a child task loses status, pshermes first attempts to find and reattach to the same native execution using its existing identity, without creating a new task or repeating tool side effects. If reattachment cannot establish a reliable outcome, the task remains unknown and ADR-0011 still requires an explicit user decision before a new attempt. This offers recovery without violating the no-silent-retry boundary.

State polling, adapter capability negotiation, and cancellation of a recovered task need further specification.
