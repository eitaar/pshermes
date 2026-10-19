---
status: accepted
---

# Prepare and validate all affected native MCP configurations before committing deletion

After verifying that all managed AI work is inactive and holding the work-admission barrier (ADR-0104), pshermes prepares the next native MCP configuration projections for every affected Pi, Hermes and dsh runner, validates their structure and expected managed-entry removal, and only then commits deletion to its canonical registration catalog. If any preparation or validation fails, the deletion is rejected and the previously accepted catalog entry remains authoritative. This favors consistency and recoverability over updating central state first and trying to repair broken runner files later.

Preparation may use temporary staged files or reversible saved artifacts; neither pre-validation nor central commit implies that a currently running native client has already reloaded. Per ADR-0077, the user still explicitly restarts affected runners before new configuration becomes effective, with restart-required work admission behavior retained (ADR-0081; Q104 remains open for global YOLO).

A multi-file filesystem write is not intrinsically atomic. Implementation must track durable transaction state, minimize partial writes, clean up uncommitted staged data, and provide rollback or recovery for crashes between preparation, canonical commit, and per-runner application. The transaction protocol, storage locations, crash recovery replay, and how invalid native config sources are reported remain open.
