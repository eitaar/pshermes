---
status: accepted
---

# Isolate affected runners while the user revokes compromised MCP credentials externally

On suspected compromise of MCP credentials, pshermes contains affected native runners and blocks additional affected work, while the user revokes the token with the actual issuing provider. pshermes does not implement a universal external-provider revocation API. This is simpler than a provider-specific credential system while giving a meaningful local emergency response.

Emergency containment is distinct from the normal globally idle-only managed MCP registration deletion (ADR-0104). Use supported native cancellation or isolation where available, without claiming any already-running tool finished, all connections disconnected, or the credential was invalidated. Unknown native outcomes remain unknown; no automatic retry. Control Plane approval and Top-level YOLO mode changes do not substitute for issuer-side revocation.

Precise emergency UX, how to identify affected runners, local containment verification and external revocation confirmation remain open.
