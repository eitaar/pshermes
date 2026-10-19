---
status: accepted
---

# Require an explicit restart to apply changed MCP registrations

When pshermes adds, modifies, or removes a centrally managed MCP registration, the affected native runner configuration is staged for its next user-initiated safe restart. pshermes does not automatically restart a busy or idle runner simply because its MCP configuration changed. This protects native session continuity and avoids surprise interruptions, at the cost of old registrations remaining loaded for longer.

pshermes must clearly identify runners with pending updates and must not claim the running native MCP client has immediately dropped a removed server. The same restart boundary also applies when a centrally managed MCP definition replaces a colliding native registration (ADR-0092). Central policy can block operations where it demonstrably intercepts them; urgent credential revocation or unprotected retained connections may require separate immediate containment. Removing an MCP registration places a runner with the old registration loaded in restart-required quarantine, prohibiting new work before an explicit safe restart (ADR-0081). Existing in-flight work is allowed to finish under still-enforced policies (ADR-0086). Calls to a removed MCP during that work, emergency credential revocation, rollback and active-task safety remain separate design questions.
