# Usage, timing, errors and compaction diagnostics — design

Ticket: [#66](https://github.com/eitaar/pshermes/issues/66) (part of [#58](https://github.com/eitaar/pshermes/issues/58)).
Research was done in conversation on 2026-11-15 against Pi 1.5.2, dsh 0.2.2-rc.1 and the installed Hermes tree; this document records what the sources actually offer before any code is written.

## Intent

An owned view shows a reply but not what it cost. The owner cannot see tokens spent, how long the model took, whether the provider retried, or what compaction removed. Manual compaction is impossible from the WebUI at all.

The gap matters most when something goes wrong. A turn that silently retried three times and then succeeded looks identical to one that answered immediately, and a conversation whose history was compressed looks identical to one that was not.

## What the runtimes actually expose

### Pi reports per-attempt usage natively

A real Pi transcript (`pi-agent/sessions/…/2026-11-14T15-15-44-471Z_*.jsonl`) carries this on each assistant message:

```json
"usage": { "input": 30075, "output": 11, "cacheRead": 0, "cacheWrite": 0,
           "reasoning": 0, "totalTokens": 30086,
           "cost": { "input": 0, "output": 0, "total": 0, "totalFromProvider": false } },
"timestamp": 1794669350248,
"durationMs": 2480,
"responseId": "resp_03055e0c…",
"rawStopReason": "completed"
```

So Pi has per-attempt usage, a native duration and an attempt identity. `durationMs` is the model call, not the round trip.

### Hermes reports session totals only

`state.db`'s `sessions` table carries `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens` and `api_call_count`, all cumulative. The `messages` table has a `token_count` column that is `NULL` on every one of the 341 rows inspected, and `session.usage` in `tui_gateway/methods_session.py:1448` returns that same cumulative snapshot.

There is no per-attempt split. Hermes cannot answer "what did this attempt cost".

### dsh already renders all of this

`@deepseek-ai/dsh-token-meter` registers a `tokenUsage` projection whose `apply` reads `event.data.usage` from `assistant/message` (and a streamed `usage` chunk), treats `llm/retry-started` as closing the previous slot so a retry adds rather than replaces, and exposes `{uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens}`. `dsh-client-ui-chat` renders it through `TurnUsagePanel` from `useProjection("tokenUsage")`.

Nothing needs to be invented on the display side. The projection is fed by events, and pshermes emits the events.

## Approaches

### A. Emit dsh's own events and let its UI render them (chosen)

pshermes attaches `usage` to the `assistant/message` it already appends, in dsh's bucket shape, and emits `llm/retry-started` when the runtime reports a retry. dsh's `tokenUsage` projection and `TurnUsagePanel` then work unchanged, for both harnesses, with no new UI code.

- Pi: pass `message.usage` through, mapping input→uncachedInputTokens, output→outputTokens, cacheRead→cacheReadTokens, cacheWrite→cacheWriteTokens.
- Hermes: no per-attempt figure exists, so **omit `usage` entirely** rather than sending a made-up one. The panel then shows what dsh shows for an unattributed attempt: nothing. This satisfies "unknown usage is not zero" by construction rather than by convention.

Rejected the alternative of synthesising Hermes per-attempt usage by diffing cumulative totals: compression, retries and concurrent calls make the delta unattributable, and a wrong number is worse than an absent one.

### B. A pshermes-owned diagnostics panel

Build a separate view fed by a new store. Rejected: dsh already renders usage and the parity tracker's boundary says to reuse existing dsh UI. A second panel would also drift from the native one.

### C. Report totals only, no per-attempt attribution

Simplest, and honest for Hermes. Rejected as the primary approach because Pi can do better and the ticket's first criterion asks for attribution; it survives as the Hermes behaviour within approach A.

## Decisions

### Usage

`assistant/message.data.usage` carries dsh's bucket shape `{uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens}`. Pi supplies it; Hermes omits the field. The view never reports `0` for an unattributed attempt, because the field is absent rather than zero.

Turn totals in dsh's projection are sums over attempts that reported usage. A turn with a mix of attributed and unattributed attempts therefore under-reports, and the panel must say so: when any attempt in the turn had no usage, the turn is marked partial rather than presented as complete.

### Timing

`durationMs` from Pi is a native model-call duration and is reported as such. Nothing equivalent exists on Hermes, so no model duration is claimed there.

TTFT is **not** available natively on either harness. If shown at all, it is a pshermes receipt measurement and must be labelled as one: the time from pshermes dispatching the prompt to the first streamed chunk arriving. It includes transport and the child process, so it is not the provider's TTFT and must never be presented as such.

### Errors and retries

Both harnesses already surface failures through pshermes's `agent/error`. This ticket adds classification, not a new retry loop: the observed stop reason and error code are preserved on the durable record, and a retry is reported as `llm/retry-started` so dsh's projection opens a new usage slot. pshermes must not retry anything itself; the native runtime owns retry policy.

Quota and authentication failures keep their existing categories (`authenticationError`, `startFailure`); the design adds the distinction between "the attempt failed and was retried" and "the turn failed".

### Compaction

Pi exposes `compact` over RPC; Hermes exposes `session.compress` (`tui_gateway/compute_host.py:456`). A manual compaction route reuses the existing busy/pending guards, refuses when a turn runs or an unknown outcome is pending, and reports the native result.

Automatic and manual compaction must reconcile history the way the existing unknown-outcome guards already require: after compaction the native history changed, so the fingerprint is re-established only from a verified read, never by blind rebaselining. Compression is exactly the kind of history change that must not be blessed without checking.

### Retention

Diagnostics survive reload and Host restart because they are recorded as session events, not held in memory. The projection is rebuilt from the durable log on cold read, which is the same mechanism the inbox uses.

## Testing

- Pi: an assistant message with usage reaches `assistant/message.data.usage` in dsh's bucket shape; a retry emits `llm/retry-started` and adds a second attempt's usage.
- Hermes: an assistant message carries **no** `usage` key, and the turn is reported partial rather than zero.
- A turn mixing attributed and unattributed attempts is partial, and its total is not presented as complete.
- Manual compaction refuses while a turn runs or an unknown outcome is pending; on success it reconciles the fingerprint from a verified read.
- Diagnostics survive a remount: the projection is derived from the durable events, not from memory.

## Out of scope

- Per-attempt attribution on Hermes. It has no such data; inventing one is worse than the gap.
- Any pshermes-owned retry loop.
- Cost display for providers whose catalog reports no price: the value would be zero, which is the "unknown as zero" mistake this design rejects.
