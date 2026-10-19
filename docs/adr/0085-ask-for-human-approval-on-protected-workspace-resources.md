---
status: accepted
---

# Require explicit human approval for protected resources within a workspace

Resources designated as protected (such as a local .env containing credentials or key material) are not eligible for routine automatic approval merely because they are inside the current working directory. A native tool action affecting such a protected resource must instead request explicit human approval, subject to applicable native and central explicit denials. This allows deliberate maintenance of sensitive project files while keeping ordinary in-workspace edits automatic (ADR-0076).

Protected status must be matched against actual resource targets rather than raw path-string prefixes; indirection, renaming, symlinks, shell commands, read access and exfiltration risks require attention. A human approval does not override an explicit deny or automatically grant continued arbitrary access to unrelated sensitive resources. Built-in sensitive-resource patterns are active by default and can be extended or adjusted by explicit user configuration (ADR-0089). Protected-resource reads and writes require human approval in the ordinary central approval profile and are never covered solely by Hermes session YOLO (ADR-0091). The Top-level YOLO profile explicitly supersedes this *central Ask* requirement only while active (ADR-0097). Canonical resource identity, matching of symlinks and indirect access, and safe prompt redaction remain open.
