---
status: accepted
---

# Use explicit deterministic approval rules rather than a contextual risk classifier

The Central Approval Coordinator determines allow, deny, or ask from reproducible rules about the invoked tool, arguments, target resources, and execution context. For the initial simple policy, operations targeting paths outside the working directory require a user approval unless a more specific authorized rule applies. Inside-workspace calls are not implicitly safe: write operations, external side effects, or calls with uninspectable effects may still require confirmation or be explicitly denied.

Rule evaluation must not assume textual path prefixes are sufficient to establish containment; symlinks, relative paths, shell commands and indirect file effects complicate classification. When effects cannot be established reliably, do not silently treat the operation as in-workspace. A contextual ML/LLM risk classifier is not required for this approval policy; this does not affect the separately optional runner prewarm predictor (ADR-0028).

The ordering of explicit deny, allow, existing valid session grants, ask, and Hermes YOLO autonomy signal is subject to ADRs 0019, 0069, and 0070. A signal to skip manual prompts does not supersede a central policy prohibition. Precise default rules and the detailed fallback for unclassifiable commands remain open.
