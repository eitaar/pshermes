---
status: accepted
---

# Run MVP demo runtimes unrestricted, only in processes pshermes starts

For the MVP demonstration, pshermes starts each runtime it manages with that runtime's native unrestricted configuration: dsh through the shipped `danger-full-access` permission preset (sandbox `danger-full-access`, approval `never`), and Pi through the permission configuration its installed approval extension accepts for a launched process. The scope is limited to those processes. The user's own dsh and Pi sessions keep their current settings, and the WebUI shows that the session is running unrestricted.

Central approval coverage does not exist yet (ADRs 0069 and 0079), and a native approval request during a demo would block the run with nowhere to answer it. Running unrestricted by explicit choice keeps the demo movable while making the absence of enforcement visible instead of implied. This is per-process configuration chosen at launch, not the global Top-level YOLO intent of ADR-0100, so ADR-0099's all-or-nothing activation and ADR-0106's persisted restoration do not apply.

Neither the documentation nor the UI may describe the milestone as centrally approved or production-safe while this holds. Demo tasks stay small, disclosed, and deterministic. When the native approval bridge is implemented, it replaces the launch configuration rather than the surrounding design: the Control Plane still decides which processes it starts and with which permissions, and the UI still reports the effective profile.

**Open verification.** Pi exposes no core unrestricted flag; its approval behavior is governed by an installed extension, so the exact configuration pshermes passes to a Pi child is confirmed against the pinned Pi version before the first delegated task runs.
