---
status: accepted
---

# Start agent runners on demand and prewarm predicted implementers silently

pshermes uses on-demand runner lifecycle management and may start an eligible runner early when current conversation context suggests that its services may soon be needed. For example, if Hermes is coordinating an Opus-based conversation and a model–harness mapping selects a Pi harness for GPT-based implementation, a likely upcoming debugging request can prestart Pi so a later explicit or agent-initiated delegation incurs less startup latency. Prewarming must be distinct from starting the user's actual task: it creates no speculative edits or tool execution. If later context makes that runner unnecessary, the idle prewarmed process may be shut down without routine user notifications. This trades some speculative resource cost for reduced apparent latency while preserving native agent loops.

Prediction source, mapping-table location and precedence, prewarm depth, budget, idle eviction signals, and protections for active tasks and sessions require further decisions. A speculative warmup is not authorization to execute the anticipated task.
