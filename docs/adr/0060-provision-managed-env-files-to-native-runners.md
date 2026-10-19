---
status: accepted
---

# Provision runner-readable managed environment files from pshermes secrets

The canonical configuration for secret values remains pshermes' local .env (ADR-0033). At a runner's startup or controlled restart, pshermes copies the selected credentials that runner is authorized to use into a runner-readable managed .env file, rather than relying solely on transient process environment injection. This favors compatibility with native CLI tools that read dotenv files but increases the number of secret-bearing files that must be permissioned, updated, and cleaned up.

The managed files remain derived artifacts rather than independent secret authorities and must never be checked into version control or emitted into logs. Runner environment provisioning merges only pshermes-managed keys into existing .env content (ADR-0063), keeping unrelated settings intact. Atomic updates, key collisions, file permission policy, secret rotation and revocation, and stale-copy cleanup remain open.
