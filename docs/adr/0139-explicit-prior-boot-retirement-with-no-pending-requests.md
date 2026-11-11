# ADR-0139: Explicit prior-boot retirement with no pending requests

## Status

Superseded by [ADR-0140](0140-one-startup-lock-instead-of-an-ownership-ledger.md). A startup lock whose holder is gone is taken by the next start, so no retirement command exists.

## Context

After ADR-0138 retirement and successful returning authorization, Windows rebooted again during guarded Host startup. The retained startup owner has a bound authentication registration and adopted consumers, but no pending managed requests. Normal admission correctly refuses the old boot. Request abandonment correctly refuses an empty request set. Neither operation should be bypassed by manually editing protected ownership.

## Decision

Add an explicit `recover retire-owner` operation, separate from `recover abandon`.

The caller supplies the exact previous boot, saved registration and acknowledgment of prior-boot ownership retirement. It is available only to a commissioned installation with a bound startup owner, a claimed Host and an empty managed-request ledger. Any reserved, dispatched or uncertain request refuses. Repair ownership and unbound/incomplete startup ownership remain unsupported.

Reuse ADR-0138's strict Windows boot/start-tick proof for every recorded identity. Same-boot, future, malformed, mixed or opaque non-Windows evidence refuses. Retired PID reuse is not authority to terminate or inspect the replacement process. Null consumer reservations may remain only after strict prior-boot proof.

Protected authentication must be settled except for the reboot reauthorization hold, belong to the exact previous boot, and match the supplied registration and former owner's registration/generation. Refresh/logout uncertainty, pending registration, locks and mismatches retain ownership unchanged.

Atomically preserve the entire former owner in the existing protected recovery audit ledger and retire current ownership. The new audit variant uses `outcome: no-pending-requests` and `acknowledgment: prior-boot-owner-retirement`; it is valid only across a proved boot change with an empty ledger and bound startup owner. Existing `unknown` audits remain byte-for-byte equivalent as data. This new outcome describes only the local managed-request ledger, not proof about every remote operation.

Advance ownership boot only. Leave credentials and native histories untouched. The new audit enforces the same explicit same-registration returning-login hold as ADR-0138, including any further reboot before that login. No startup, refresh, logout or account replacement may bypass that hold. No request is replayed.

## Approaches

- Reuse request abandonment with an empty request set: rejected because it would mislabel a local ownership retirement as an unknown inference outcome.
- Manually clear ownership or create a new installation: rejected because it bypasses the public safety boundary and loses the exact evidence/account binding.
- Explicit no-pending-request retirement: selected. It reuses the existing transaction, strict proof and audit shape while retaining a distinct outcome and CLI intent.

## Operational boundaries

Retained preview execution requires exact source and input pins, an exclusive durable pre-mutation inventory baseline, independent review, fresh core checks and correlated readback. Do not repeat a transaction after an ambiguous result. Do not stop a reused PID. Returning authorization is a separate human operation through the normal browser; no cookie copying or challenge bypass.
