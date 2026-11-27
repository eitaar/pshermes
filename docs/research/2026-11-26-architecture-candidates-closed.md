# Architecture candidates closed by measurement (2026-11-26)

Seven consolidation candidates survived the ADR-0147 retirement and the provider
inversion. Each was measured before any code changed; all seven are closed, and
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

## 4. One pre-step module for skills, references and attachments — closed

`skill-invocation.js`, `session-reference.js` and `attachments.js` are each
reached from the same seam: dsh's `agent/pre-step` hook never runs for a foreign
Agent, so the adapter renders what that hook would have rendered. Measured over
meaningful lines, they share almost nothing:

| Pair | Meaningful lines | Identical |
| --- | --- | --- |
| `session-reference.js` (59) / `skill-invocation.js` (32) | 91 | 3 |
| `attachments.js` (55) / `skill-invocation.js` (32) | 87 | 0 |
| `attachments.js` (55) / `session-reference.js` (59) | 114 | 0 |

What they share is the loop skeleton and one `session.append('user/message')`
call. The work is different in each: one appends skill instructions to the
prompt, one appends an untrusted snapshot of a cited conversation, one replaces
the message's input blocks with staged paths and native image input. Merging
them behind one interface would bind three independent concerns while the
orchestration they sit in (`agent.js`'s `begin`, about 30 lines) shrinks by at
most 15. Verdict: the three modules are the seam, not a duplication.

## 5. The vendored deletion fork — trimmed, not delegated

dsh has no session-deletion package (its bundled `@deepseek-ai` set stops at
persistence, formats and projections), so the 1,508-line derivative of
`pshermes-session-deletion` cannot be replaced. It could be scoped: of 1,427
lines inside function bodies, six functions are reachable from dsh's archive hook
and 1,254 belonged to the upstream plugin's Client-shaped HTTP routes, which no
pshermes code called. Removing them left `host.js` at 192 lines and its test at
166, with the archive hook as the whole interface.

## 6. One local-catalog module, three shapers — closed

Five modules read the loopback catalog and shape it: `dsh-local-models.js` (114),
`pi-local-models.js` (68), `hermes-local-models.js` (29), `model-discovery.js`
(53) and `local-model-capabilities.js` (41). Together they hold **176** meaningful
lines, and the only line any two of them share is
`const provider = 'pshermes'`.

Each shapes a different consumer: dsh's `llm` adapter registration, Pi's
`refreshModels` extension hook, Hermes' picker projection, the discovery request
itself, and the capability/effort mapping all three reuse. The shared *concept*
already lives in one place — `local-model-capabilities.js` — so a merged module
would collect the three registrations, which fail independently and are loaded by
three different processes. Verdict: no.

## What remains, and why it stays

| Surface | Lines | Why it is not removable |
| --- | --- | --- |
| `client.js` dashboard panel | ~600 | pshermes' own product surface: Overview, Setup publication, connection management, sign-in |
| `conversations.js` routes | 334 | Protocol translation from dsh's browser seat to each harness' own settings, models, discard and questions |
| `gateway.js` + `backend.js` | 398 | Hermes' gateway contract and backend lifecycle; Hermes exposes no pshermes-facing equivalent |
| `runtime.js` / `pi-runtime.js` | 1,507 | Two protocols, one interface; measured above |
| `skill-invocation.js` / `session-reference.js` / `attachments.js` | 372 | Three jobs at one seam; measured above |
| `dsh/pi/hermes-local-models.js` + `model-discovery.js` + `local-model-capabilities.js` | 305 | Three consumers, one concept already extracted; measured above |
| `model-configuration.js` / `projection.js` / `model-registry.js` | 874 | The published native record itself (ADR-0147) |

A dead-module sweep over the 42 remaining adapter modules finds none: every file
is imported by source or published through the exports map.
