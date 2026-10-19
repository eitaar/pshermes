---
status: accepted
---

# Require streaming capability for conversational runner integrations

A Runner Adapter serving the interactive conversation role must expose streamed incremental events through a typed streaming capability, rather than relying on polling or turn-boundary snapshots as its primary chat output. pshermes can therefore offer a consistent responsive conversation experience across the supported chat integrations. This sacrifices compatibility with chat-only APIs that provide final responses but no externally consumable event stream, while retaining the lifecycle-only mandatory adapter core (ADR-0049): adapters used only for non-conversational roles are not automatically required to support streaming.

This is an integration requirement on the specific adapter/API path, not a claim that every possible version or entry point of a named harness exposes the needed stream. The streaming adapter converts relevant native events to normalized events while retaining native details where necessary (ADR-0056). Which event kinds are mandatory and how to degrade after streaming breaks mid-session remain undecided. Native history reconciliation remains canonical (ADR-0037).
