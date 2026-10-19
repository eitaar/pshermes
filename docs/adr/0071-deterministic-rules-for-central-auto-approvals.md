---
status: accepted
---

# Use explicit deterministic approval rules rather than a contextual risk classifier

The Central Approval Coordinator determines allow, deny, or ask from reproducible rules about the invoked tool, arguments, target resources, and execution context. For the initial default policy, ordinary file reads and writes whose effects can be verified as confined to the working directory are automatically allowed, while paths outside it require human approval unless an explicitly authorized narrower rule applies (ADR-0076). In-workspace location alone does not override explicit denial or make a command with external or unknown effects ordinary.

Rule evaluation must not assume textual path prefixes are sufficient to establish containment; symlinks, relative paths, shell commands and indirect file effects complicate classification. When effects cannot be established reliably, do not silently treat the operation as in-workspace. A contextual ML/LLM risk classifier is not required for this approval policy; this does not affect the separately optional runner prewarm predictor (ADR-0028).

For the ordinary centrally enforced profile, edited policy rules are evaluated from the latest validated revision for each newly intercepted call (ADR-0093), and explicit deny wins (ADR-0019). Hermes YOLO may automatically satisfy only Ask decisions made by explicitly YOLO-eligible rules (ADR-0091); a global YOLO flag cannot reclassify protected-resource prompts or unknown effects into routine auto-approval. A signal to skip manual prompts does not supersede a central policy prohibition. Unclassifiable or indirect effects request user approval rather than silently receiving automatic permission (ADR-0080), unless a stricter explicit denial applies. Protected resources in the workspace require human approval (ADR-0085); unknown effects still escalate under ADR-0080. A curated initial set of low-risk Ask rules is YOLO-eligible in Hermes sessions (ADR-0095); the exact rule identities remain to be specified. Configuration of protected resource patterns, canonical path verification and the limits of individual human authorization remain open.
