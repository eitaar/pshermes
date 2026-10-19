---
status: accepted
---

# Require explicit human approval for protected resources within a workspace

Resources designated as protected (such as a local .env containing credentials or key material) are not eligible for routine automatic approval merely because they are inside the current working directory. A native tool action affecting such a protected resource must instead request explicit human approval, subject to applicable native and central explicit denials. This allows deliberate maintenance of sensitive project files while keeping ordinary in-workspace edits automatic (ADR-0076).

Protected status must be matched against actual resource targets rather than raw path-string prefixes; indirection, renaming, symlinks, shell commands, read access and exfiltration risks require attention. A human approval does not override an explicit deny or automatically grant continued arbitrary access to unrelated sensitive resources. The catalog of protected resources, read-versus-write handling, prompt redaction, and the way unclassifiable commands are restricted remain open.
