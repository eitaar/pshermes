---
status: accepted
---

# Use pshermes environment configuration as the secret source of truth

pshermes owns the authoritative local secret configuration in its `.env`; when a runner needs a credential, pshermes provisions the relevant values to that runner's environment or `.env` as a managed copy. Runners retain independent native tool settings, but do not own separate canonical secrets. This reverses the runner-owned credential authority decided in ADR-0027 (and therefore supersedes it) while preserving shared-tool authorization and per-runtime permission enforcement.

Only credentials required and authorized for a runner should be copied. The master `.env` and all copies must be excluded from version control and protected from logs and unauthorized reads; copying raw keys to a runner expands the set of processes and files that can expose them. Runner provisioning uses managed runner-visible .env files (ADR-0060) and retains unmanaged runner settings (ADR-0063), synchronized at startup or a safe restart boundary (ADR-0036). The canonical pshermes value wins on a collision involving a managed key (ADR-0066). Removal of stale copies, credential rotation/revocation, ownership permissions, and selection of authorized credentials for each synchronized MCP registration are still pending. The deprecated broker is not a fallback execution path.
