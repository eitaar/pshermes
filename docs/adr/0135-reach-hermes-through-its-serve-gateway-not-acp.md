---
status: accepted
---

# Reach Hermes through its own serve gateway, not its ACP adapter

pshermes starts its own headless Hermes backend with `hermes serve --isolated --host 127.0.0.1 --port 0`, discovers the assigned port from the spawn ledger, submits turns with the JSON-RPC `prompt.submit` method over the WebSocket transport, and turns unrestricted execution on per session through `config.set` (`yolo`). The user's `config.yaml`, the user's desktop session, and the machine-level server the desktop attaches to are left alone. The bundled ACP adapter (`hermes-acp`) is not used.

ADR-0064 already excluded ACP, and this gateway is Hermes' own first-party surface: its desktop client connects to it, it carries streaming events and native session identity, and it exposes session-scoped permission control. That last property is what ADR-0134 needs, because unrestricted execution must apply to the session pshermes drives without rewriting the user's configuration. The alternative headless path, `hermes chat --format stream-json --pass-session-id --resume`, exists and is simpler to wire, but it restarts the process each turn, so waiting for a delegated child task would become child-process management rather than protocol.

pshermes therefore owns this gateway's lifecycle: start, port discovery, readiness, and crash reporting. Two consequences follow. The desktop app and pshermes each keep their own backend, so a YOLO session in one never changes the effective profile of the other. The verified surface is Hermes Agent 0.22.2: `prompt.submit`, `session.interrupt`, `config.set`, and the session identifiers those methods use. A Hermes upgrade that renames them is a supported-version break, which ADR-0057 already requires adapters to declare.
