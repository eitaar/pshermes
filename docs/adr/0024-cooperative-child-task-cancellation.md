---
status: accepted
---

# Request child-task cancellation cooperatively through the native runner

pshermes asks the runner that owns a child task to cancel it rather than assuming tasks can be forcibly isolated and killed. This supports native execution semantics without requiring a dedicated worker for every delegated job, but a cancellation request may not immediately stop already-running operations. The system must distinguish a request to cancel from confirmation that the task has stopped.

Timeout handling, confirmation semantics, supported runner capabilities, and explicit force-stop escape hatches remain undecided.
