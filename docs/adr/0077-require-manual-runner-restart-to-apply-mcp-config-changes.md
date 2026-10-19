---
status: accepted
---

# Require an explicit restart to apply changed MCP registrations

When pshermes adds, modifies, or removes a centrally managed MCP registration, the affected native runner configuration is staged for its next user-initiated safe restart. pshermes does not automatically restart a busy or idle runner simply because its MCP configuration changed. This protects native session continuity and avoids surprise interruptions, at the cost of old registrations remaining loaded for longer.

pshermes must clearly identify runners with pending updates and must not claim the running native MCP client has immediately dropped a removed server. The same restart boundary also applies when a centrally managed MCP definition replaces a colliding native registration (ADR-0092). Central policy can block operations where it demonstrably intercepts them; urgent credential revocation or unprotected retained connections may require separate immediate containment. Removing an MCP registration places a runner with the old registration loaded in restart-required quarantine, prohibiting new work before an explicit safe restart (ADR-0081). MCP removal is accepted only after all managed AI jobs and native tool calls are verified inactive (ADR-0104), so no in-flight work is expected to finish after deletion. Existing sessions may be idle; affected runner restart is still user-initiated. Preparation and validation of all affected native configuration projections happen before committing a managed MCP deletion (ADR-0108); this does not require immediately restarting active native clients. Emergency credential revocation, durable rollback, and externally introduced configuration drift remain separate concerns.

Under ADR-0131, emergency credential compromise triggers local containment of affected runners and external user-performed provider revocation; this does not mean the MCP registration is immediately deleted or that token revocation is confirmed.
