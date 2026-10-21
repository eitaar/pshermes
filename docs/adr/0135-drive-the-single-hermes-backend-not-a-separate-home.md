---
status: accepted
---

# Drive the single Hermes backend, without inventing a separate Hermes home

pshermes uses the one Hermes installation on the machine. It does not create a second home, a named profile, or a copied configuration: every Hermes session, credential and setting is treated as pshermes' own state. Turns reach a running `hermes serve` backend over its `/api/ws` JSON-RPC transport; when no backend is running, pshermes starts one. Hermes' bundled ACP adapter stays unused (ADR-0064).

Two upstream facts decide the wording of that decision, both read from Hermes Agent 0.22.2.

`--isolated` is not state isolation. The server records the flag in the spawn ledger so attach-first discovery never adopts the process; profile routing is unaffected. State lives in `HERMES_HOME` (context override, then environment variable, then the platform default), with named profiles under `<HERMES_HOME>/profiles/<name>`. A second `hermes serve` for the same home does not bind a second port: it finds the first process through the host rendezvous lock and attaches. Choosing not to separate therefore means one home, one backend, one state database, and two clients of it.

`--stop` is not a per-process operation. It stops every running Hermes web server on the machine, so pshermes never calls it. pshermes stops only a backend process it started itself, and when it attaches to one it did not start, it leaves the process running on shutdown.

The rest of the integration surface is fixed by the same build. Readiness is announced on the child's stdout as `HERMES_BACKEND_READY port=<n>`, which is how pshermes learns the port; the spawn ledger is the desktop's attach ladder and does not need to be read. The WebSocket upgrade is gated only when the bind is non-loopback, or when `dashboard.public_url` names a non-loopback host; in gated mode the upgrade needs a single-use ticket from `POST /api/auth/ws-ticket`, and pshermes never logs a ticket value. Turns use `prompt.submit`, cancellation uses `session.interrupt`, and unrestricted execution is a per-session `config.set` (`yolo`), so no global `config.yaml` edit is needed and ADR-0134's per-session rule holds.

Consequences to state plainly. pshermes sessions and the user's own Hermes sessions share one state database, one set of skills, and one credential pool; a change made by either side is visible to the other, and that is the accepted cost of not partitioning. A Hermes upgrade that renames `prompt.submit`, moves `/api/ws`, or alters the readiness sentinel is a supported-version break under ADR-0057, not a silent degradation. Until a real connection test is recorded in issue #4, the handshake, the ticket path and the session-continuation sequence remain **source-verified but untested end to end**.
