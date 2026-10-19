---
status: accepted
---

# Do not prewarm a runner without an explicit model–harness mapping

An unknown model or task role that has no configured Model–Harness Lookup Table match does not trigger automatic prewarm. pshermes must not guess a substitute harness from capability discovery in this case. Explicit mapping provides predictable resource activation and honors the user's stated model-to-runner assignments, while requiring maintenance when models change.

This restriction is on *speculative prewarm selection*, not a ban on choosing or starting an available runtime explicitly through the ordinary routing flow. Table validation, ambiguity resolution, and model aliases are unresolved.
