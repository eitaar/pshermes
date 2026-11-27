---
status: accepted
---

# ADR-0146: pshermes serves the harnesses from a local provider

Status: accepted (2026-11-20). Replaces, for model/provider provisioning, the
per-harness projection design of ADR-0137 once the new route ships; ADR-0137's
central-registry concepts (canonical identity, per-provider reasoning semantics,
no cross-provider fallback) carry over unchanged.

pshermes currently provisions models by writing each harness's native config
(models.json / config.yaml / dsh settings) and waiting for restarts or verified
applies. We decided instead to run pshermes itself as an independent local
provider: the user starts it once, it owns all upstream credentials (one SIWC
login and API keys), and dsh, Pi and Hermes all point at one
`http://127.0.0.1:<port>/v1`. The harnesses keep tools and conversation history;
pshermes only relays model traffic and injects credentials.

Verification basis (isolated loopback probes, fake Responses upstream, dummy
bearer, 2026-11-20): Pi and dsh updated a running catalog; Hermes accepted an
explicit unlisted model. The dsh and Hermes stream probes supplied the tool
result from their drivers, not from a complete native tool loop. These were
mechanism tests, not evidence of installed picker or real SIWC support. Reports:
`docs/research/local-provider-model-discovery.md` and the probe report under
`%TEMP%/pshermes-probe/pi-probe-report.md`.

## Decisions carried from the design grilling (Q1–Q14, 2026-11-20)

- Independent process, manually started; no OS service, no auto-start (Q5).
- One shared connection point, but the wire protocol follows each upstream
  (Responses vs Chat Completions); no generic cross-protocol conversion (Q2).
- Management UI stays the dsh sidebar only; no second web UI, no management CLI.
  Operations require dsh; inference does not (revised Q13).
- Upstream catalog is the source of model entries: each configured connection's
  full listing feeds the catalog (Q6); only models known to be chat-capable
  appear in pickers (Q7); unknown-purpose models stay catalog-only (Q9).
- New models become selectable by reopening the picker in an existing
  conversation; no apply, no restart, no in-flight turn mutation (Q3).
- The same upstream model through SIWC and through an API key are distinct
  choices; no silent fallback to a different billing identity on failure (Q4).
- Catalog-fetch-only failures are per-connection: last-confirmed entries serve
  both existing and new conversations, with a last-confirmed timestamp (Q8/10/11);
  confirmed auth expiry or model removal stops dispatch to that connection only.
- Anyone on the same machine holding the local inference key may use inference
  (Q14); that key never grants management operations or upstream-credential
  visibility. External-app SIWC use remains in design scope, unresolved.

## Consequences

- Model-addition config distribution, pending holds and live apply exist only to
  retire; nothing in the new route needs them. Removal planning starts only after
  real-SIWC relay and live-Host gates pass.
- Non-chat models (images, embeddings) are visible in the catalog but not
  selectable in chat until chat capability is identified.
- pshermes must keep the SIWC wire discipline it already enforces
  (`store:false`, `stream:true`, terminal-event settlement) at the relay boundary.
  It now lives in the provider's `relay.js` and `siwc-stream.js`; the adapter's
  superseded copy was deleted.
- Superseded earlier probe conclusions (a live dsh cannot observe a new model
  without config writes) do not apply: `llm/models-updated`, Pi extension
  re-registration and Hermes' unlisted-id acceptance are the respective live
  mechanisms, and all three are proven.
