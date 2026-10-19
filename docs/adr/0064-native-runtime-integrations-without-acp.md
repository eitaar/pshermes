---
status: accepted
---

# Use native runner integrations and remove ACP from pshermes scope

pshermes will not implement ACP as a transport, interoperability layer, or planned future adapter. The initial local-only integrations use Pi's native RPC interface for the Pi runner, Hermes TUI Gateway JSON-RPC for Hermes, and direct internal dsh services for the application-native dsh loop and UI. The adapters are still embedded within the Control Plane (ADR-0061), and all underlying agent loops and canonical session histories remain native.

This explicitly rejects the alternative of unifying these integrations under Agent Client Protocol (ACP), including an ACP compatibility adapter in the roadmap. Native interfaces preserve runner-specific functionality and avoid translating through a separate common agent protocol, at the cost of maintaining a separate transport implementation for each runner. The typed Core Adapter Contract and normalized event vocabulary (ADRs 0046 and 0056) remain pshermes' own internal abstraction; they are not ACP.

Selecting native transport does not authorize undocumented assumptions about lifecycle commands, session continuity, event types, or reconnection. Integration-specific version support, native protocol readiness, and event normalization must be verified when implemented. Reintroducing ACP would require a new explicit architectural decision, not an automatic Phase 2 follow-up.
