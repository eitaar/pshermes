---
status: accepted
---

# Use each runner's native unrestricted execution settings for Top-level YOLO

The global profile is not merely a changed pshermes decision function: pshermes must also transition Pi, Hermes, and dsh into their supported native unrestricted permission behavior. This is necessary for a common user-visible mode that does not leave one harness repeatedly prompting after the Control Plane stopped requiring approvals.

Pi ordinarily has no built-in permission prompts but may have extension-based tool restrictions; a pshermes-managed restriction must be disabled or changed as part of the global profile. Hermes documents a native YOLO/off approval mode; dsh exposes unrestricted/YOLO permission presets. These capabilities provide implementation candidates, not proof that every installed version and currently-running session can be switched safely in place. Per-runner adapter capability and transition semantics must be verified.

Unrestricted native permission behavior does not mean elevated OS process rights, bypassed account permissions, ignored provider rules, or a guarantee about tools outside the selected runtime. The mode must not be represented as successful for a harness that still enforces a conflicting native permission mode. Reversibility, ownership of existing user settings, profile restoration, and behavior for sessions already executing remain to be settled.
