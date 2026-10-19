---
status: accepted
---

# Finish a committed MCP registration deletion after crash recovery

For a managed MCP deletion whose canonical catalog transaction was already durably committed before pshermes crashed, restart recovery rolls the transaction forward to complete or repair all affected native runner configuration projections. This makes the committed catalog state authoritative rather than resurrecting the deleted MCP just to avoid dealing with a partial write. A failed deletion *before* the canonical commit remains aborted, preserving the prior canonical registration under ADR-0108.

The recovery journal or equivalent durable marker must distinguish committed from uncommitted transactions, make the roll-forward idempotent, and preserve backups or repair metadata without exposing credentials in logs. Until the committed deletion's projected state is consistent, affected runners must not be admitted for new AI jobs; completed projection repair still does not mean a live native MCP client has reloaded the new config (ADR-0077). Affected runners remain restart-required after staging. Ambiguous transaction status, persistent disk failure, or inability to validate a runner must be surfaced for explicit repair rather than guessed or auto-retried as an unrelated operation.
