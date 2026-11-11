---
status: accepted
---

# ADR-0140: One startup lock instead of an ownership ledger

## Context

pshermes exists to do three things from the dsh WebUI: use each harness, hand it the
managed ChatGPT credential, and choose the harness by model. It accumulated a second
system to serve those three: an ownership ledger comparing launcher, Host, consumer and
request process identities across boots; a durable request ledger recording every
managed request as begun, dispatched, finished or uncertain; an abandonment audit with
pairing rules; PowerShell ACL verification on every protected-store transaction; and
recovery commands that existed only to repair the state those records created.

That system answered one question: *may a managed request whose remote outcome is
unknown have been billed, and must it never be resent?* A dsh plugin does not have to
answer it. The harness that made the request reports its own outcome, and the operator
who would pay for a resend is the one deciding to resend.

The cost was not only conceptual. A prompt paid about one second of store work before
dsh was called at all, and the state machine could refuse to start an installation that
had shut down cleanly and then rebooted, because the recovery path demanded an audit
record that only an existing owner could produce.

ADR-0138 and ADR-0139 defined that system. Both are superseded here.

## Decision

Mutual exclusion is one lock. It lives in the canonical configuration directory, records
the holder's process id and boot id, refuses a live holder with a named refusal code, and
treats a lock whose holder no longer exists as free. Remaining locks are claimed by
renaming the lock directory, so two starts cannot both win and neither can remove a lock
the winner just created. The plugin takes the lock when it is applied and releases it when
it is disposed; the CLI takes it before launching dsh and releases it afterwards.

A crash, an aborted sign-in and a reboot are therefore the same case: the next start takes
the lock. There is no commissioning step, no reservation, no retirement command and no
audit trail of prior owners.

Admission before a managed request resolves the credential for the configuration
generation the session was admitted under and checks that the generation still matches.
It writes nothing. A logout or account replacement fails the next request; a request that
fails after dispatch is reported by the harness, and pshermes neither records nor resolves
its outcome.

The protected credential store keeps its lock, its atomic rename and its owner-only file
mode inside the user's configuration directory. ACL inspection, the long-lived PowerShell
helper and the icacls protection step are removed: the file is inside a directory the
operator already owns, and re-verifying that on every read cost seconds per transaction.

## Consequences

- Two pshermes instances on one configuration directory are refused; nothing records why
  an earlier instance stopped.
- A previous managed request may have completed remotely and pshermes will not know. The
  operator decides whether to resend. This is the same responsibility they hold in dsh,
  Pi and Hermes on their own.
- The credential file is protected by `0600` and its directory, not by verified ACLs. On
  platforms that do not report POSIX mode bits, the directory is the whole protection.
- The plugin applies without a launcher, which is what makes pshermes installable into an
  existing dsh.
- Tests no longer assert on process enumeration, audit records, ACL verification or boot
  geometry. A test that needs any of those is a sign the ledger came back.
