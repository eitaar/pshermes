# pshermes

A local multi-harness agent workspace integrating **Hermes**, **Pi**, and **dsh**, while each keeps its native agent loop and conversation history.

**First milestone:** use the existing **dsh WebUI** to talk to **Hermes**, then have Hermes delegate tasks to **Pi** or **dsh** through a thin pshermes Control Plane.

See [MVP implementation scope](docs/MVP.md), [ADR-0132](docs/adr/0132-prioritize-hermes-first-dsh-and-pi-vertical-slice.md), and the [domain glossary](CONTEXT.md).

A bounded local PoC now creates Hermes conversations from the WebUI (brand dropdown), streams replies with thinking/tool history, resumes the same native conversation after a Host restart, supports Stop, and keeps ordinary dsh sessions working. See [verification and limits](docs/verification/2026-10-22-new-hermes-conversations.md). Hermes conversations show read-only native model/approval metadata rather than misleading dsh controls; this uses a pinned-UI CSS workaround, not permission enforcement ([verification](docs/verification/2026-10-23-hermes-settings.md)). A full Harness selector, model/permission editing and Hermes delegation to Pi/dsh are **not yet complete**; this is not production-ready.
