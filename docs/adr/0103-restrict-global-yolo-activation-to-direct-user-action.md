---
status: accepted
---

# Only a user-controlled pshermes entry point may enable Top-level YOLO

Enabling the pshermes-wide unrestricted execution profile requires an explicit action by the local user through a trusted pshermes UI or CLI. Pi, Hermes, and dsh agent messages, tool calls, delegated child tasks, MCP content, and runner-originated requests cannot authorize or auto-toggle the mode. This prevents a normally permission-constrained agent from granting itself an unrestricted profile and makes the privileged transition visibly attributable to user intent.

The user can request YOLO persistently (ADR-0100), but persistent intent alone is not proof that all native runners have adopted it after restart (ADR-0099). Turning the mode OFF restores preexisting native permission settings (ADR-0107) after pending native tool calls reach their safe boundaries (ADR-0105). Exact local UI/CLI authorization, confirmation UX, external native setting drift and emergency recovery semantics remain open.
