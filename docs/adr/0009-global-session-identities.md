---
status: accepted
---

# Identify sessions globally while retaining native runtime IDs

pshermes assigns a global session identifier and maintains an association to the owning runtime and that runtime's native session identifier. Using a pshermes ID avoids cross-runtime collisions and makes links into the session index stable without replacing the IDs required for native resume. This is preferred to exposing native IDs as the sole universal identifier.

How to recover a missing or changed native ID, and how to discover runtime-created sessions, are separate decisions.
