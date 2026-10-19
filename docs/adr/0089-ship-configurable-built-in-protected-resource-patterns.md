---
status: accepted
---

# Start with protected-resource presets and allow user customization

pshermes provides built-in sensitive-resource identification patterns, including dotenv-style credentials and private key material, and allows the user to add or explicitly adjust protected resource rules. This is preferred to an empty-by-default list because routine in-workspace auto-approval (ADR-0076) should not silently treat common local secrets as ordinary project files. It trades potential extra human approval prompts and false positives for safer initial handling.

Protected resources require human approval for relevant reads and writes (ADR-0085), and ordinary Hermes YOLO cannot satisfy these prompts (ADRs 0091 and 0095). The semantics of the separate requested Top-level YOLO profile are not yet decided (ADR-0096). User customization of an Ask policy is not permission to override an independent explicit deny. Patterns should work against canonicalized targets, avoid logging sensitive values, and cover likely renamed/indirect paths to the extent native pre-execution interception can validate them.

The precise initial preset list, user-rule precedence, recognition of secrets embedded in otherwise normal files, and how uninspectable commands interact with protected-resource rules remain open.
