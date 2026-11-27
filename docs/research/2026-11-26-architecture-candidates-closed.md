# Architecture candidates closed by measurement (2026-11-26)

Three consolidation candidates survived the ADR-0147 retirement and the provider
inversion. Each was measured before any code changed; all three are closed, and
this note records the evidence so they are not re-proposed.

## 1. One shared runtime for Pi and Hermes — closed

`pi-runtime.js` (755 lines) and `runtime.js` (752) expose the same session
interface (`submit`, `discard`, `compact`, `readSettings`, `listCommands`,
`setModel`, `setReasoning`, `dispose`), which invites a common base class.

Measured: of 433 meaningful (non-comment, >25 character) lines in
`pi-runtime.js`, **41** appear identically in `runtime.js`, and those are imports
plus a handful of one-line statements. The bodies speak different protocols —
Pi's NDJSON RPC child versus Hermes' gateway JSON-RPC — so a shared base would be
an abstraction over the *shape* of the interface while every behaviour stayed in
subclasses.

Verdict: the duplication is structural, not accidental. The shared thing is the
interface, and it is already shared by convention. Extraction would add
indirection without deleting a line.

## 2. Deleting pshermes' model picker — closed

`client.js` hooks `ctx.modelDirectories.directoryFor`, replaces
`directory.catalog` and `directory.projected` for owned sessions, and loads the
harness's catalog from `/api/pshermes/<harness>/models`. That looks like a
reimplementation of dsh's picker and was flagged as the largest remaining
duplication.

Measured: the hook is ~60 lines at `client.js:604-665`. dsh's
`ModelDirectoryResolver` is a client service that reads a catalog derived from
dsh's own `llm` providers, and it is the only owner of per-session selection
state. A Pi session's selectable models are Pi's, and a Hermes session's are its
gateway's, so the alternatives are (a) register a per-session dsh provider for
every open harness conversation — more code than the shim, and it requires dsh
to accept per-session provider registration — or (b) keep the shim.

Verdict: the shim is the smaller integration, not a duplicate. The remaining
`client.js` bulk is pshermes' own dashboard panel (Overview, Setup, connections),
which ADR-0147 keeps because dsh's native Models page cannot express an upstream
connection list or its secrets.

## 3. Retiring the change pipeline — closed by ADR-0148

Delegating changed files to dsh's stock `dsh-workspace-changes` deleted 355
source lines and nine test files. See ADR-0148 for the accepted non-git
trade-off.

## What remains, and why it stays

| Surface | Lines | Why it is not removable |
| --- | --- | --- |
| `client.js` dashboard panel | ~600 | pshermes' own product surface: Overview, Setup publication, connection management, sign-in |
| `conversations.js` routes | 334 | Protocol translation from dsh's browser seat to each harness' own settings, models, discard and questions |
| `gateway.js` + `backend.js` | 398 | Hermes' gateway contract and backend lifecycle; Hermes exposes no pshermes-facing equivalent |
| `runtime.js` / `pi-runtime.js` | 1,507 | Two protocols, one interface; measured above |
| `model-configuration.js` / `projection.js` / `model-registry.js` | 874 | The published native record itself (ADR-0147) |

A dead-module sweep over the 42 remaining adapter modules finds none: every file
is imported by source or published through the exports map.
