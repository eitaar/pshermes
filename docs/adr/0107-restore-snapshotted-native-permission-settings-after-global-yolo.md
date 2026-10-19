---
status: accepted
---

# Restore each harness's previous native permission configuration when Top-level YOLO ends

Before enabling Top-level YOLO for an affected native runner, pshermes records the runner's actual permission configuration so that disabling the global mode restores those settings rather than imposing a single pshermes-defined standard configuration. This honors separately customized Pi, Hermes and dsh settings and prevents a temporary global autonomy mode from silently replacing individual runner preferences.

Restoration must be applied through supported native configuration/mode interfaces at a verified safe boundary (ADR-0105) and checked before reporting that the ordinary profile is effective. Saved prior settings also inform rollback after a partial activation failure (ADR-0102). Snapshots must remain recoverable for a mode that persists across Control Plane restarts (ADR-0100), but secrets or unrelated configuration need not be copied into a permission snapshot.

If native configuration changed independently while YOLO was active, pshermes detects the conflict and asks the user which values to keep, rather than blindly overwriting the external edit with its snapshot (ADR-0110). Snapshot retention, atomicity, restore failure containment, and whether a snapshot is restored once per process or per native session are implementation questions.
