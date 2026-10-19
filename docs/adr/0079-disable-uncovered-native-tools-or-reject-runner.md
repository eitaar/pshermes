---
status: accepted
---

# Disable unprotected tools but allow a partially covered runner to operate

In the ordinary centrally enforced profile (distinct from Top-level YOLO under ADR-0097), when an agent runtime's Native Approval Bridge does not intercept a particular installed tool or plugin action, pshermes may keep the runner available in its centrally enforced profile only if that unprotected capability can be demonstrably disabled through the native runtime. Remaining verified, approval-gated tools may continue to run; the disabled capability must not remain indirectly reachable through another ordinary tool path. This also applies to newly forbidden MCP calls on a quarantined runner (ADR-0088).

If disabling is not possible or cannot be verified, pshermes rejects the runner for that centrally enforced execution profile rather than silently offering an unaudited bypass. This favors useful partial harness functionality over rejecting all runners that contain a nonconforming plugin, while preserving the fail-closed intent of ADR-0069. This guarantee applies to tool execution paths within testable native coverage, not arbitrary OS actions initiated outside the tool gate.

The approved tool set is frozen for each running instance: new tools/plugins cannot become executable until restart-time validation (ADR-0082). Coverage checks at startup, native change detection and disabling, supported runner versions, MCP tool enumeration, indirect execution channels, and clean error reporting still require per-runner validation.
