---
status: accepted
---

# Use a small mandatory adapter core plus typed optional capabilities

Every Runner Adapter implements a stable, minimal Core Adapter Contract for lifecycle control, readiness/health, and capability discovery. Features whose native support differs across Hermes, dsh, and Pi—such as session resumption, event streaming, task cancellation, or native task reattachment—are declared through explicit typed capability interfaces rather than faked as universal operations. This retains uniform supervision and type-safe integration while allowing different agent runtimes to expose their true capabilities without altering their native agent loops.

The Control Plane must check a capability before using it and must not infer availability from the mere existence of a runner. Missing support is reported or handled by an explicitly designed compatible path rather than a fake success. Lifecycle-only mandatory core (ADR-0049) and static capability declaration (ADR-0050) are now settled. Conversational runners must expose their streaming event capability (ADR-0053), while the mandatory core remains lifecycle-only. An interactive chat role has a fixed required capability profile (ADR-0058), including a streaming capability (ADR-0053). Detailed method signatures, compatibility checks, and error behavior for genuinely optional capabilities remain open.
