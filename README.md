# pshermes

A local multi-harness agent workspace integrating **Hermes**, **Pi**, and **dsh**, while each keeps its native agent loop and conversation history.

**First milestone:** use the existing **dsh WebUI** to talk to **Hermes**, then have Hermes delegate tasks to **Pi** or **dsh** through a thin pshermes Control Plane.

See [MVP implementation scope](docs/MVP.md), [ADR-0132](docs/adr/0132-prioritize-hermes-first-dsh-and-pi-vertical-slice.md), and the [domain glossary](CONTEXT.md).

This repository currently documents architecture and implementation priorities; the planned MVP paths are **not yet an implemented feature**.
