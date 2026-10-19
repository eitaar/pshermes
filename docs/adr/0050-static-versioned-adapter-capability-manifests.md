---
status: accepted
---

# Declare optional runner capabilities statically in the adapter

Each Runner Adapter declares a versioned, typed capability manifest rather than negotiating its supported operations through dynamic runtime probing at startup. This makes contracts straightforward to audit and test, and decouples ordinary startup from a capability-handshake round trip. Its downside is the risk of drift when a native runner version changes underneath an adapter.

The Control Plane must not treat an advertised capability as proof that an incompatible runtime implementation will succeed; failing operations are reported. Native-version compatibility declarations, startup preflight checks, and how capability mismatches are diagnosed remain open.
