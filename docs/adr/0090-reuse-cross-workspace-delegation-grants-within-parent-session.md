---
status: accepted
---

# Reuse approved child workspace destinations within one parent session

A user-granted cross-workspace delegation authorization is reusable for later child tasks from the same originating parent session when they target the same identified workspace, subject to grant expiration and revocation. This reduces repeated prompts during iterative collaboration across two projects compared with single-child approval, while remaining narrower than permitting delegation to every workspace registered in pshermes.

The grant authorizes a *delegation destination*, not arbitrary tool operations within that destination, broad path access, or reuse by a different parent session. Tool decisions remain subject to the child's own workspace-relative policies (ADR-0083), protected resources (ADR-0085), inherited tool-grant bounds (ADR-0072), and explicit denials (ADR-0019). The target must be verified using a reliable workspace identity; simple string prefix matching must not confer extra directory access. After parent session closure, a previously granted right to *start new* cross-workspace child tasks is not extended by the bounded continuation for already active children (ADR-0114).

Cross-workspace session grants are also invalidated by Control Plane restart (ADR-0094), even where the originating native session can be resumed. Grant duration defaults, configuration scope, destination identity matching, and revocation propagation remain open.
