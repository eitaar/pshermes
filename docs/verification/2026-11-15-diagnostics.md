# Usage, timing, errors and compaction on the real WebUI

Ticket: [#66](https://github.com/eitaar/pshermes/issues/66). Branch `hootl-66-diagnostics` deployed over the owner profile adapter; Host started through `src/startup.js` on port 7470 and driven over the Host's own HTTP RPC surface.

## What was checked

A fresh owned Pi view answered `DIAG-OK` and its durable events carried:

```json
"usage":  { "inputTokens": 30081, "outputTokens": 8, "cacheReadTokens": 0, "cacheWriteTokens": 0 }
"timing": { "durationMs": 2995, "durationSource": "native" }
"usageAccounting": { "attributed": 1, "unattributed": 0, "complete": true }
"systemSource": { "kind": "system-prompt" }
```

`usage.inputTokens` is dsh's declared `TokenUsage`; dsh's `tokenUsage` projection derives its own buckets from it. Pi's `durationMs` is the runtime's own measurement, labelled `native` rather than a pshermes receipt time.

## Defects this verification found

### A recorded system prompt made whole sessions unreadable

The deployed branch failed to activate at all:

```text
pshermes-hermes-adapter (@pshermes/hermes-adapter): SessionPersistenceCorruptionError:
session "session-pshermes-pi-…": stored log is corrupt: SessionFormatError:
format v4 message requires a producer-owned source kind
```

`#84` began recording Pi's rendered system prompt as a `system/message` event without a `source`. `dsh-session-format-v3-to-v4`'s `assertV4MessageSources` requires `source.kind` and refuses `'plugin'`. One affected stored log stops the plugin from activating, so every pshermes route answered 404 and no view of either harness could be created.

Fixed on branch `hootl-62-system-prompt-source` (PR #86) with `source: { kind: 'system-prompt' }`, the kind `MessageSourceMap` declares for the rendered prompt. The two stored logs that already carried a sourceless node were moved to `%TEMP%\psh66-corrupt-quarantine`; this change does not rewrite existing logs.

### Hermes session totals were reported as this attempt's cost

A live Hermes turn showed `usage {inputTokens: 12808, outputTokens: 9}`, but Hermes' `message.complete` carries `_get_usage(agent)` — `session_input_tokens` and friends, cumulative for the session. Attaching it to `assistant/message` states a cost the attempt did not incur, which is exactly what the design forbids. Hermes now sends no `usage`, and `usageAccounting.complete` reports the gap honestly.

## What was not checked

- TTFT: no native value exists on either harness, and no receipt measurement was added.
- A successful Pi compaction: both Pi views were too small, so Pi answered `Nothing to compact (session too small)`. What is verified is that the refusal left the view intact (`recoveryRequired` absent, `status: ready`) and that the route answered 409.
- The Hermes compaction call returned `200 {"compacted":true,"status":"compressed","removed":0,…}` with `before_tokens` equal to `after_tokens`, which for a two-message session is a no-op rather than a meaningful compression.
- dsh's own `TurnUsagePanel` was not opened in a browser; the evidence is the durable events the projection folds, not a rendered panel.
