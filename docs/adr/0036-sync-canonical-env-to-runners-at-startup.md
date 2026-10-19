---
status: accepted
---

# Synchronize managed runner credentials at startup and safe restart boundaries

The canonical source for local secret configuration remains `pshermes/.env` (ADR-0033). pshermes provisions only the allowed keys required by a runner into its environment or managed `.env` at the time that runner starts. If the canonical source changes while a runner is active, the runner receives those updates when it next safely reloads its configuration or restarts, rather than relying on continuous live synchronization. This respects native environment-loading behavior and avoids hot-changing credentials during tool execution, at the cost of possibly stale credentials in long-running processes.

Runner credentials are provisioned through managed .env files rather than solely as ephemeral process environment variables (ADR-0060). The method of determining a safe restart, urgent key revocation, conflicts with runner-created settings, and removal of stale copied values remain open. Never commit master or managed `.env` contents or include raw keys in logs.
