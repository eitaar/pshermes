---
status: accepted
---

# Make predictive prewarming optional and keep normal cold start as the execution fallback

pshermes exposes a configuration option to enable or disable predictive prewarming. It is an optimization, not a prerequisite for working sessions or task delegation. When it is disabled, unconfigured, or the optional predictor is unavailable or fails, pshermes simply skips speculative startup without treating the situation as an application error. When a real session or delegated task needs that runner, pshermes starts it normally on demand and applies the existing native-startup error policy from ADR-0014 if the actual runtime fails to start.

Prewarm is disabled by default and requires explicit opt-in (ADR-0044). How to surface diagnostic status without disruptive alerts, and whether a disabled predictor is checked at configuration reload or at use time are not yet decided. A missing prewarm classifier must not become a forced dependency for pshermes.
