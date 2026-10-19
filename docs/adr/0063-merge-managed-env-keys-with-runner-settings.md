---
status: accepted
---

# Merge only managed credentials into existing runner environment files

pshermes provisions centrally owned secret values by updating only the set of environment entries it manages in a runner's existing .env file, preserving unrelated keys and settings the runner or user already controls. This favors native CLI compatibility and avoids unexpectedly deleting runner-specific configuration, trading a simpler fully-generated file for more careful parsing, ownership tracking, and update conflict handling.

The canonical pshermes .env remains authoritative for managed secret keys (ADR-0033), and synchronization occurs at runner startup or a safe restart boundary (ADR-0036). On collisions for pshermes-managed keys, the canonical central value wins (ADR-0066); unmanaged runner keys remain untouched. Malformed dotenv files, atomic backup/rollback, temporary-file permissions, and revocation of deleted managed keys still need an explicit policy. All secret-bearing copies must be excluded from source control and diagnostic logs.
