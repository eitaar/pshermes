# Owned Agent Maintenance Implementation Plan

**Goal:** Let dshmarket acquire idle pshermes Agents without allowing concurrent native turns.

1. In `packages/pshermes-hermes-adapter/test/agent.test.js`, exercise the real mounted Agent with a held callback, followup, Stop, disposal and busy admission. Run the focused Node tests and observe the unsupported-operation failure.
2. In `src/agent.js` of the same package, add a private maintenance phase; reuse the projected inbox, cancellation and idle tracking. Verify the focused tests and existing Agent regressions.
3. Open a PR. Update the adapter on clawd without changing sessions, provider, or credentials; check the Host and market after restart. Do not interrupt an active turn or an executing package update.
