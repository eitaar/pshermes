---
status: accepted
---

# Prefer verified live native permission transitions for existing sessions

When enabling or disabling pshermes Top-level YOLO while native sessions already exist, pshermes prefers a direct, verified native permission-mode transition that keeps each session and agent loop intact. If a runner version cannot safely switch a session live, the affected runner needs a controlled safe restart/recovery boundary; pshermes must not mislabel an unconverted session as YOLO-active. This avoids unnecessary loss of conversational continuity while allowing runner-specific fallback when live change is unavailable.

Global activation still follows all-or-nothing semantics (ADR-0099); no mixed rollout state is exposed as successfully active. A requested transition may remain pending until active tool calls reach a safe boundary; it is not authority to interrupt arbitrary unconfirmed work or retry an unknown tool outcome. Per-runner capability/version checks, state restoration for native CLI settings, user communication, and the effect of toggling while child tasks exist require further design.
