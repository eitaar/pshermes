---
status: accepted
---

# ADR-0149: retire the native contract test lanes

Status: accepted (2026-11-27)

## Context

The adapter suite carries two opt-in lanes that had never run on this repository's own
machines: the three-harness browser composition (gated on `PSHERMES_DSH_ENTRY`,
`PSHERMES_PI_CLI`, `PSHERMES_HERMES_SOURCE`, `PSHERMES_HERMES_PYTHON`) and the
`PSHERMES_CODEX_CONTRACT=1` native contract suite. Both were written while pshermes owned
the harnesses' ChatGPT credential and its refresh, admission and publication rules.

[ADR-0147](0147-retire-native-model-distribution-and-the-direct-siwc-bridge.md) removed all
of it: SIWC access tokens exist only inside the Local Provider process, no harness is
admitted, pinned or renewed by pshermes, and each harness reaches the loopback row instead.

With all four binaries finally configured, the lanes measured:

- the composition test failed at preparation, because its fixture's `models.yml` declared no
  loopback provider, which the current projection refuses by design;
- the `PSHERMES_CODEX_CONTRACT=1` suite reported 14 passing and 47 failing. The failures
  asserted central resolution before native dispatch, managed routes, and a pinned
  `@deepseek-ai/dsh-llm-pi-ai` version range (`0.2.1-rc.3`, `0.2.1-rc.5`) that the installed
  `0.2.2-rc.5` violates; the remainder failed on the older `ctx.waterfall` plugin API and on a
  stale `mappings.put`-only stub.

## Decisions

1. **Both lanes are deleted, not repaired.** The contracts they assert do not exist in the
   product any more, so a passing version would have to be written from scratch against a
   moving dsh internals surface. Repairing them would have kept a suite alive whose subject is
   gone, and keeping them skipped keeps exactly the failure mode that hid the ADR-0147 Pi
   startup defect: a red path nobody runs.
2. **What they claimed to protect is covered elsewhere.** Central auth, SIWC request/response
   shape and publication live in `packages/pshermes` (51 tests) and run on every gate. The
   real-binary behaviour is measured by `probes/pi-zero-models.mjs` and
   `probes/hermes-zero-models.mjs`, and the adapter keeps always-on real-Pi and real-dsh cases
   (deletion, Stop, persistence, native changes).
3. **Environment-gated coverage must be run at least once.** A gate that has never been
   enabled is treated as an unverified claim, not as coverage: before this decision the
   adapter reported 0 failures while 79 cases were skipped, and enabling them exposed the Pi
   startup defect immediately.

## Consequences

- `packages/pshermes-hermes-adapter` no longer has a `PSHERMES_CODEX_CONTRACT` lane; the six
  test files and their fixtures (`codex-*`, `siwc-node-loop`, `siwc-publication-*`, the Hermes
  gateway/client Python fixtures) are gone, together with four files nothing referenced.
- A future need for native contract evidence is met by extending the probes, not by reviving
  these files: a probe fails loudly on the owner's machine instead of silently skipping.
- The remaining environment variables (`PSHERMES_DSH_ENTRY`, `PSHERMES_PI_CLI`,
  `PSHERMES_HERMES_SOURCE`, `PSHERMES_HERMES_PYTHON`) still gate real-binary adapter cases,
  and those must stay green with all four set.
