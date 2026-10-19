---
status: accepted
---

# Add a separate pshermes-wide unrestricted execution profile as a design goal

pshermes will expose a distinct, explicitly selected Top-level YOLO mode whose desired user experience is to let **all managed harnesses** (Pi, Hermes and dsh) operate without ordinary per-tool approval friction or pshermes-managed operational restrictions. This responds to a need for a single global autonomy mode, rather than setting each runner's native YOLO flag independently. The ordinary centrally enforced profile, its Deny Wins rule (ADR-0019), and the Hermes-only selective YOLO semantics (ADR-0091) remain unchanged when this profile is inactive.

This ADR establishes a product-level requirement; ADRs 0097–0100 settle central policy bypass, native unrestricted modes, all-or-nothing activation, and persistent intent. They do **not** establish that transitions into and out of the profile are fully implemented or verified across all supported native runner versions. Native permission restrictions, sandboxing, OS-level restrictions, model or provider limitations, and unhooked plugin paths cannot be assumed removable by pshermes. The mode must clearly represent actual per-runner support, and unverified or partially disabled protections must never be presented as fully unrestricted.

ADRs 0097–0100 explicitly override central enforcement for the **active YOLO profile only**, while ordinary-mode safety policy remains intact. Changes to already-running sessions prefer verified live native transitions (ADR-0101), incomplete changes trigger rollback (ADR-0102), and only a direct user action can request activation (ADR-0103). Pending details include safe fallback restarts, rollback failure containment, mode restoration across restarts, treatment of an offline runner, Q104's unresolved interaction with MCP restart quarantine, emergencies, and requested-versus-active status.
