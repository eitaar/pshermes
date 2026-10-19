---
status: accepted
---

# Declare compatible native runtime version ranges

Runner adapters publish supported native runtime version ranges in their static capability manifests instead of accepting only a small allowlist of explicitly tested releases. A version compatibility gate validates the installed runner against those declared ranges before enabling affected capabilities. This reduces adapter maintenance across compatible native updates, but may admit regressions within a range, so broad bounds must reflect justified compatibility expectations rather than unsupported guesses.

The precise version expression format, prerelease policy, checking installed versions after upgrade, and capabilities that can be narrowed independently remain separate implementation decisions. Unverified range membership is not a promise that every exposed method will succeed.
