---
status: accepted
---

# Prefer verified live native permission transitions for existing sessions

When enabling or disabling pshermes Top-level YOLO while native sessions already exist, pshermes prefers a direct, verified native permission-mode transition that keeps each session and agent loop intact. If a runner version cannot safely switch a session live, the affected runner needs a controlled safe restart/recovery boundary; pshermes must not mislabel an unconverted session as YOLO-active. This avoids unnecessary loss of conversational continuity while allowing runner-specific fallback when live change is unavailable.

Global activation still follows all-or-nothing semantics (ADR-0099); no mixed rollout state is exposed as successfully active. A requested transition waits until the affected native tool invocations finish and a verified safe boundary is reached (ADR-0105); it is not authority to interrupt unconfirmed work or retry an unknown tool outcome. Pre-YOLO native permission settings are restored on exit (ADR-0107), with external setting conflicts detected (ADR-0110). If a call does not reach a safe boundary within the transition timeout, the requested switch is aborted (ADR-0109). Per-runner capability/version checks, safe-boundary detection, user communication, and long-lived child-task behavior require further design.
