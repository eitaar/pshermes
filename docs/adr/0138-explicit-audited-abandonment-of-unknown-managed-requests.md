---
status: superseded by 0140
---

# Explicitly abandon unknown managed requests without inventing their outcome

A lost inference response can leave central request ownership fenced even after
native history records an error. Native settlement, an idle process, process exit,
or a quota-like error message does not establish the remote request outcome.
ADR-0130 remains the rule for proof-based delivery recovery. ADR-0136's session
turn discard does not release central request ownership.

An installation operator may instead explicitly accept permanent uncertainty.
This is a new loss/abandonment policy, not proof of failed or absent delivery.
The operation names every retained request ID and requires acknowledgment that
remote completion and billing may have occurred. It does not replay a request,
create an assistant result, or mark a request completed, failed or undelivered.

The operation is local to the same canonical installation and holds the existing
protected ownership transaction throughout validation and commit. It refuses
unless every recorded launcher, Host, consumer and request executor identity is
verified exited; within the same boot, unknown liveness and an unadopted consumer
both refuse. A reused PID with a different verified identity is not the former process.

A Windows prior-boot retirement is also permitted, but boot-ID inequality alone
is not proof. Fresh trusted OS identity must supply numeric Windows boot/start
ticks. The persisted boot must be strictly earlier, and every recorded identity
must have that exact prior boot and a valid start tick between its boot and the
current boot. Current/future, malformed or mixed identities refuse. Non-Windows
opaque boot IDs cannot establish this ordering and remain unsupported.
After this strict prior-boot proof, unadopted consumer reservations may also be
retired: their exact tickets and null identities remain in the former-owner audit,
not rewritten as observed process exits. Windows processes cannot survive the
proved reboot; a missing enrollment identity still cannot establish same-boot
exit. No ticket is individually deleted, no historical request outcome is inferred,
and no old prompt is replayed. This exception does not apply to ordinary startup,
shutdown, consumer retirement or same-boot abandonment. Only the
abandonment transaction and the bounded owner-null returning-login reservation
below may advance the installation boot. All other admission, shutdown and
account operations retain their boot-change refusal.
After successful strict prior-boot proof, current occupants of retained PID
numbers are irrelevant to retirement; the protected transaction still freshly
verifies the current operator and executor identities before proceeding.

Same-boot abandonment requires stored authentication matching the retained
registration/generation with no unresolved renewal/logout attempt. Prior-boot
retirement instead requires the same protected registration/generation and its
recorded prior boot, still barred as reauthorization-required. It must not
refresh or use the old bearer token. Authentication locks refuse in both cases.
An unresolved active refresh/logout attempt refuses even when a boot change also
requires reauthorization. Credentials and native/view histories remain untouched. An expired but otherwise settled access credential
is not itself evidence of refresh uncertainty; ordinary central renewal remains
responsible for its later use.

One atomic protected commit appends an immutable-in-product abandonment record
containing the exact former ownership snapshot and boot, operator identity,
timestamp, explicit acknowledgment and outcome `unknown`, and retires the old
owner. Prior-boot retirement advances only ownership's boot identity, not auth. No
public mutation deletes or edits these records. Existing records survive later
startup, request settlement and recovery. Storage limits fail closed rather than
silently evicting evidence. A pre-commit failure retains the old hold; a lost
post-commit response must be inspected rather than retried with invented IDs.

After same-boot recovery, later startup may use the existing central credentials.
After prior-boot retirement, startup remains barred until an explicit official
returning login reauthorizes the same saved registration in the same installation.
That flow must verify the existing client, issuer and subject before activating
fresh tokens; no old refresh request is replayed. The protected prior-boot audit
makes this returning-registration requirement durable: until its saved
registration records successful authorization on the retirement boot or a later
boot, startup, omitted/different login selection and logout refuse. Status remains
read-only on the current ownership boot; status itself cannot cross a boot change.
If another Windows reboot occurs before reauthorization, explicit consenting
login selecting exactly that saved registration may reserve repair ownership
only when the commissioned installation's owner is exactly null. Inside the
protected ownership transaction, both current operator/executor identities and
executor ancestry must be freshly verified, with valid current-boot start ticks
and strictly increasing numeric Windows boots. The retained qualifying retirement
must still require returning authorization. Protected auth must retain its exact
registration/generation binding, settled saved credentials and no pending
registration or unresolved refresh/logout attempt anywhere in the store.
A single commit advances only ownership boot and creates its ordinary repair
reservation; auth, audits and histories remain unchanged before OAuth. Auth's
saved authorization boot may predate the retirement boot and is not advanced by
reservation. Existing owners (including exited repair owners), completed recovery,
missing/unsafe stores and unsupported boot proofs refuse without this admission.

Public account writers reserve ownership first; native auth obtains ownership
context first, and credential resolution follows request reservation. The
ownership transaction excludes these writers throughout eligibility/reservation,
and the repair owner excludes them throughout OAuth. Snapshot reads do not hold
an auth lock through the commit; this does not protect against private auth calls
that omit required exclusion or arbitrary filesystem writers. Clean OAuth failure
releases the owner on the advanced boot but preserves the reauthorization hold;
same-boot status remains available. A later reboot can repeat this bounded
reservation without changing abandonment evidence. Lost reservation responses or
failed cleanup can strand repair ownership; they never authorize its bypass or
automatic cleanup.

Only verified login advances that saved registration's boot; refresh
and logout preserve it. Completion therefore needs no second ownership write or
clear flag, survives a lost post-login continuation, and does not reappear after a
later ordinary account switch. A fresh installation or silently
creating another registration is not this recovery. Only genuinely new, explicit
work is authorized; abandoned prompts are never resubmitted. Session-level native history reconciliation and discard remain
separate prerequisites. Account replacement, new installations and credential
copying are not recovery mechanisms.

Implementation and offline tests are authorized. Independent review and an
explicit execution approval are required before exercising this new policy on
the retained PR22 preview installations. No production/owner rollout is implied.
