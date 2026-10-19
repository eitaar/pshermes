---
status: accepted
---

# Switch off all pshermes central approval restrictions while Top-level YOLO is active

When Top-level YOLO is effectively active, pshermes' central per-tool allow/ask/deny policy is bypassed across Pi, Hermes, and dsh; this includes centrally imposed Deny, human approval requirements for protected resources, and central call-level blocking of a previously removed MCP registration. This accepts the user's intended fully unrestricted **pshermes approval** experience instead of merely auto-satisfying Ask prompts. Native tool execution remains direct and no Control Plane tool-execution broker is introduced (ADR-0068).

This explicitly supersedes, **for active Top-level YOLO only**, the central Deny precedence of ADR-0019 and the centrally enforced approval portions of ADRs 0069, 0085 and 0088, and central user authorization of new child workspaces in ADR-0084. All these ADRs remain accepted and binding when the ordinary profile is active. Bypassing a *central per-call policy* does not resurrect a deleted MCP registration in canonical configuration, automatically unquarantine a runner, undo stale native-client state, grant missing credentials, or bypass OS/provider access constraints.

Because the profile bypasses policy and prompts entirely, a YOLO tool execution must not be recorded as an individually human- or policy-approved operation when no such approval occurred. Activation correctness, version support, user consent, profile transitions, and the status of existing quarantine/revocation operational guards are addressed by later design decisions, not silently inferred here.
