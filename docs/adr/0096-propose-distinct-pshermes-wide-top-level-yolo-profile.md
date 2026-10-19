---
status: accepted
---

# Add a separate pshermes-wide unrestricted execution profile as a design goal

pshermes will expose a distinct, explicitly selected Top-level YOLO mode whose desired user experience is to let **all managed harnesses** (Pi, Hermes and dsh) operate without ordinary per-tool approval friction or pshermes-managed operational restrictions. This responds to a need for a single global autonomy mode, rather than setting each runner's native YOLO flag independently. The ordinary centrally enforced profile, its Deny Wins rule (ADR-0019), and the Hermes-only selective YOLO semantics (ADR-0091) remain unchanged when this profile is inactive.

This ADR establishes a product-level requirement to design that mode, **not** a claim that an unbounded mode can already be implemented uniformly across native runners. Native permission restrictions, sandboxing, OS-level restrictions, model or provider limitations, and unhooked plugin paths cannot be assumed removable by pshermes. The mode must clearly represent actual per-runner support, and unverified or partially disabled protections must never be presented as fully unrestricted.

Before enabling Top-level YOLO, explicit follow-up decisions are required on its scope versus central Deny and protected resources, whether to change native permission settings or bypass only pshermes approval, treatment of already running sessions, activation/expiry and user intent, unsupported runners, and the emergency revocation boundary. This ADR does not yet supersede security decisions or disable any policy; those decisions need direct user confirmation.
