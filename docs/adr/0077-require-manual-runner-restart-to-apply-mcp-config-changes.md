---
status: accepted
---

# Require an explicit restart to apply changed MCP registrations

When pshermes adds, modifies, or removes a centrally managed MCP registration, the affected native runner configuration is staged for its next user-initiated safe restart. pshermes does not automatically restart a busy or idle runner simply because its MCP configuration changed. This protects native session continuity and avoids surprise interruptions, at the cost of old registrations remaining loaded for longer.

pshermes must clearly identify runners with pending updates and must not claim the running native MCP client has immediately dropped a removed server. Central policy can block operations where it demonstrably intercepts them; urgent credential revocation or unprotected retained connections may require separate immediate containment. Whether a runner with a removed MCP registration may accept new turns before restart, rollback behavior, and active-task safety remain open.
