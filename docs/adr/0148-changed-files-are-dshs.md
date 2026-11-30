---
status: accepted
---

# ADR-0148: changed files are dsh's, not pshermes'

Status: accepted (2026-11-26).

pshermes used to produce the changed-files card for Pi sessions itself: a Pi
extension captured whole files before and after each `write`/`edit`, a service
turned that into `structuredPatch` hunks and native-shaped tool arguments, a
store kept it durable per turn, and a bridge read dsh's own observer from an
isolated service realm so the two could be composed. That is 355 lines across
five modules plus a layer patch that hid the stock service from the root.

We decided to delete all of it and let dsh's bundled
`@deepseek-ai/dsh-workspace-changes` report every harness' changes, including
Pi's.

## Why it was redundant

The stock plugin observes `turn/start`, `tool/result` and `turn/end` on the
Session and diffs git working-tree snapshots taken at the turn boundaries. A Pi
session in pshermes *is* a dsh Session: pshermes appends exactly those events as
Pi reports them. The evidence was already in the repository —
`test/native-changes.test.js` runs the composition and records
`ready.summary === { files: 1, added: 1, deleted: 1 }` from natural Session
events and two snapshots, with no pshermes-side change service involved.

The pshermes pipeline existed for two reasons that no longer hold: to supply
`nativeArgs` for the card's argument-derived fallback, and to keep before/after
bytes for files git does not see. With the stock plugin on the root seat the
card reads the plugin's own summary and diffs, so neither is needed.

## Accepted trade-off

Outside a git work tree the stock plugin lists only file-tool edits, and its
whole-file capture hooks (`fs/write-intent`, `tools/pre-execute`) belong to
dsh's own tool pipeline, which Pi's external process never reaches. So a Pi
session in a non-git directory shows no changed-files card. That is already the
behaviour of Hermes and dsh sessions in the same directory; the fixture records
it as `noGit.summary === null`.

The alternative — synthesizing dsh's file-intent events from Pi's RPC stream —
would restore the card at the cost of keeping pshermes in the business of
observing another process' file writes. It was rejected: it is exactly the
duplication this decision removes, and it would have to track dsh's internal
event contract forever.

## Consequence

`dsh-layer.yml` no longer isolates `workspaceChanges` and no longer inserts
`pshermes-changes-bridge`; the stock plugin occupies its normal seat. Pi
deletion stops forgetting change evidence because no pshermes-side store exists,
so a deletion settles in one pass instead of retrying a partial one.
