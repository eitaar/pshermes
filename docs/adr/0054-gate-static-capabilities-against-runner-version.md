---
status: accepted
---

# Gate static adapter capabilities on verified native runner compatibility

pshermes validates the installed local runner's version against each adapter's declared compatible native-version bounds before marking affected capabilities as available. A version mismatch disables incompatible capabilities with an explicit incompatibility report rather than hoping a later operation succeeds. This reduces runtime surprises at the expense of maintaining accurate compatibility declarations across runner upgrades.

The adapter's supported capabilities are still declared statically (ADR-0050); version verification is not runtime feature discovery and must not silently invent or add new capabilities. Adapter version constraints use declared supported ranges (ADR-0057). Treatment of unknown or unparseable versions and when to recheck after an upgrade remain open.
