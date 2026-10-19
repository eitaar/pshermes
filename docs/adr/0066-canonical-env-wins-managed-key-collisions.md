---
status: accepted
---

# Prefer canonical pshermes values for managed environment keys

When pshermes synchronizes its centrally owned secret configuration into an existing runner .env, a key that has been marked as pshermes-managed takes its value from the canonical pshermes .env even if the runner's file contains another value. Keys outside pshermes' managed set are preserved, consistent with ADR-0063. This makes central credential authority operational and reduces manual intervention, but can overwrite a runner's manual value for a centrally owned key.

Managed ownership must be explicit so an unrelated runner setting is not incorrectly claimed. A safe merge must avoid duplicate ambiguous dotenv entries, log conflicts without logging secret values, perform an atomic update and respect file permissions. Deleting a key at the source, stale copies, and urgent revocations require separate decisions.
