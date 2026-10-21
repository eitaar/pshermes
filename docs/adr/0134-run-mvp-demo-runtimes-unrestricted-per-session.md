---
status: accepted
---

# Run MVP demo runtimes unrestricted, and keep that choice per session

For the MVP demonstration, pshermes enables each runtime's native unrestricted mode for the work it drives and for nothing else. Three mechanisms, one rule.

A delegated **dsh child** runs as a session that the pshermes plugin creates inside the existing DSH Host and switches to the shipped `danger-full-access` preset with `ctx.permissionPresets.set(session, ...)`. That call writes the `permission/preset` event and drives each knob through its own setter, so only that session's `approval/policy` and `sandbox/mode` change. Other live sessions in the same Host, the configured defaults for future sessions, and the user's own chat are untouched. The service is available in the default web profile because `@deepseek-ai/dsh-permission-presets` is a dependency of the `dsh-base` bundle; a profile that drops the layer has no preset registry and pshermes must report that rather than silently running without a preset. A **Pi child** is a process pshermes starts (`pi --mode rpc`) and configures through the permission extension its pinned build ships, a Hermes turn is a session-scoped `config.set` (`yolo`) on the single backend ADR-0135 describes, and the Hermes backend itself is only started when none is running.

Two facts make this a per-session rule rather than a per-process one. In dsh 0.2.1-rc.2, approval policy is read through `ctx.approval.effectivePolicy(session)` from the last `approval/policy` event in that session's log, and sandbox mode is likewise a per-session event, so two sessions in one Host can hold different effective permissions. The dsh child therefore does not need a separate process to avoid contaminating the user's sessions.

It does, however, share the user's Host process. That is the limit of this decision and must be stated rather than implied: a runaway child, a native crash, or a memory blowup inside the dsh child is shared with the Host the user is chatting in, and pshermes cannot attribute the failure to the child with process-level evidence. The MVP accepts this trade for the cheapest possible child path. Executing delegated dsh work in a separately started `dsh --profile headless` process is the recorded migration point, to be taken when crash attribution, containment or a permission-profile mismatch actually matters. It is not required to prove the milestone.

Approval coverage does not exist yet (ADRs 0069 and 0079), and a demo that stalls on an approval request has nowhere to answer it. Choosing unrestricted explicitly keeps the demo movable while making the absence of enforcement visible. Never set the Host's configured default preset, never rewrite approval settings outside the session pshermes drives, never describe the milestone as centrally approved, and keep demo tasks small, deterministic and disclosed. The UI shows the effective profile of the session it is displaying.

**Verification status.** The per-session setter, the event names and the effective-policy read are source-verified on dsh 0.2.1-rc.2. Neither the effect on actual tool execution, nor the absence of cross-session leakage while a child runs unrestricted, has been tested yet.
