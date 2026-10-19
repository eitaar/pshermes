---
status: accepted
---

# Provide narrowly curated Hermes YOLO Ask rules out of the box

pshermes initially provides a small explicit set of deterministic low-risk central Ask rules that may be auto-satisfied when Hermes' session YOLO mode is enabled, rather than requiring the user to opt into every such rule manually. This gives the native YOLO preference useful effect without converting the ordinary central policy into blanket auto-approval. The eligible set is a configured policy set, not unrestricted access, and each use still requires verified pre-tool interception (ADRs 0069 and 0091).

Built-in YOLO eligibility must exclude protected resources, access to unauthorized external workspaces, unknown or unclassifiable side effects, central explicit denies and other categories that require a specific human authorization. Simple already-automatic reads need no separate YOLO treatment. The actual curated default rule identifiers, UX for editing them, and compatibility with Hermes native YOLO behavior are still to be chosen and tested.

This is limited to Hermes' own per-session YOLO handling and must not be conflated with the distinct proposed Top-level YOLO profile (ADR-0096).
