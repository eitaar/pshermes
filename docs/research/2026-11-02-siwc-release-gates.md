# SIWC production gates after offline qualification

Date: 2026-11-02. **Research/proposals only. Gate 1 remains blocked.**

Follow-up: the owner delegated the remaining authentication-design comparison
and engineering selection. The [completed optimization audit](2026-11-02-auth-optimization.md)
selects a concrete central-Module/access-projection/native-Adapter design,
registration policy and conservative Host recovery, with fresh 43/43 offline
contract results. Open design choices below describe this earlier checkpoint;
product composition, real authentication and release gates are still not cleared.
The subsequently authorized [central core implementation](../verification/2026-11-02-central-auth-core.md)
is now locally verified; earlier statements below that product storage/login
are entirely unimplemented describe the pre-core checkpoint, not current source.
Owner authorized the remaining-use-condition/Host-absence investigation, not
live sign-in, production auth/store/CLI, native changes or deployment.

## Completed evidence, not product delivery

Checkpoint `9b3293d` records 21 publication cases, 5 actual dsh Controller cases,
17 SIWC wire/continuation cases and 5 historical admission/Adapter cases:
**48/48 selected, zero skips**. The default suite passes **334/415**, 81 skips,
with an isolated actual Pi 1.4 installation selection. The owner selects Pi 1.5;
that installation/marker was not changed and its compatibility is unqualified.

The [verification report](../verification/2026-10-31-codex-native-contract.md)
retains the independent reviews, parent-led RED→GREEN corrections, exact
boundaries and original red logs. No product Interface is supplied by these
fixtures, and separate Controller/publication proofs are not a qualified
end-to-end production composition.

## 1. Provider-use conditions rechecked against primary sources

Sources fetched again, without signing in:

- [SIWC Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/), page dated 2026-09-29.
- [Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in).
- [Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions).
- [Token reference](https://developers.openai.com/siwc/token-sharing-open-source/token-reference).
- [Errors and recovery](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery).

The documented OSS flow is available in principle. It is not an entitlement,
provider-acceptance or legal-compliance certificate for this application.
Before a real login/release, pshermes still needs to satisfy:

1. **Own connected application.** Register as pshermes, retain its issued client
   IDs and stable host identity, and use plan access only for the user-connected
   pshermes application. Managed Pi/dsh/Hermes consumers must remain components
   of that application, not general-purpose token export to standalone tools.
   This necessary boundary does not by itself establish provider acceptance of
   a particular integration. Never pool accounts or serve another user's work.
2. **Local user control.** Persist tokens locally under the user's control, with
   appropriate access controls; do not move persistent grants to a remote or
   managed environment. Permitted user-controlled execution location does not
   imply permission for remotely managed persistent token storage.
3. **Consent, privacy and availability.** Present an adequate privacy notice
   before processing identity data, provide the required disclosures/controls,
   obtain express consent for background use, and do not require payment to this
   app for SIWC plan access. Inventory scheduled/background/auxiliary features;
   sign-in must not silently opt the user into background automation. Required
   branding/account controls are release work, not established by a dummy test.
4. **No silent billing or request replay.** Missing direct-use scope disables
   plan inference. An explicit user choice to enable it or select another
   separately configured provider is different from automatic API-key fallback.
   Usage-limit/policy/route failures do not justify silently changing billing,
   accounts or Harnesses. Preserve useful safe error metadata without token/error
   body leakage; do not replay an input with unknown native delivery outcome.
5. **Returning registration and logout.** Reuse the selected issued client ID
   and stable host ID, validate new identity before activation, retain client
   mappings at logout, and attempt documented refresh-session revocation. If
   remote revocation cannot be confirmed, disclose that instead of claiming it.
   ID-token hints go only to the OpenAI authorization endpoint and must be
   redacted from diagnostic authorization URLs; access/refresh tokens never go
   in URLs, browser storage, analytics or support logs.

This is a requirements assessment, not acceptance of terms or legal advice on
behalf of the owner. Real authentication remains a separate operational choice.

## 2. One active account does not remove saved-registration requirements

The current official accounts page explicitly requires managing separate saved
registrations, including registrations with identical email addresses. It
requires stable distinct labels, preservation of each issued client/verified
identity/token mapping, selection or addition of an account, and an indication
of the active account. Workspace binding belongs to the registration; email or
subject alone does not distinguish workspace registrations.

The approved scope has **one active pshermes account**, no pooling, and defers
new multi-account UX during feasibility work. One active account can coexist
with multiple saved registrations, but the minimal storage/account-picker and
switching behavior has not been approved or implemented. Do not silently turn
this into a one-record store that overwrites another registration, nor expand
the scope into concurrent multi-account execution.

**Open design decision:** retain one active registration while providing the
small saved-registration selection/add/reconnect/sign-out controls required by
the documented flow. Prepare and approve that design before product sign-in.
No new domain decision or ADR is accepted by this research note.

## 3. Upgrading Pi alone does not close the OAuth identity gap

Read-only inspection of installed `pi-ai/dist/auth/oauth/openai-chatgpt.js` in
both Pi 1.4.0 and 1.5.0 found byte-identical source:

`sha256:4cf9fc758a07ffe4ee022326404b5dcc86767ee4154945c0417c7f95eaecdcc2`

Its exchange checks that an ID token is present, but returns no retained ID token
or verified account identity. Its login always starts dynamic registration.
This does not satisfy pshermes' approved signature/JWKS, issuer/audience, nonce,
expiry and selected-subject validation or returning issued-client reuse.
The observation concerns this specific module, not all Pi 1.5 behavior or a
claim of a demonstrated upstream exploit.

The central auth design must therefore choose a supported implementation path
that actually exposes/verifies those values and returning registrations. Do not
patch an installed SDK, substitute another application's client ID, or assume
native login already meets the stronger pshermes contract. Current docs also
limit `force_reconsent=true` to integrations with confirmed deployment support;
ordinary login must not repeatedly force consent.

## 4. Managed-Host absence remains a race/lifetime problem

`src/startup.js` still performs:

1. Read/prepare/validate registry and native projections.
2. For mutation, require the caller's `--stopped` assertion.
3. Check Hermes discovery.
4. Publish files, then spawn the dsh entry and forward signals/exit.

There is no shared dsh Host lifetime exclusion across that check/publication/
launch sequence and the proposed repair CLI. A no-Hermes result cannot prove
no managed dsh Host. A point-in-time idle session list, free port or PID-file
absence cannot exclude a racing start. Wrapper exit also does not establish
that the actual Host and its owned native consumers have stopped.

Targeted source inspection covered dsh profile boot/shutdown, app boot,
host-webserver and cordis-host-runner. It did not establish an installation-wide
native ownership/absence contract. This bounded inspection is **not proof that
no supported mechanism exists elsewhere**. Do not infer one from unrelated
process-local Plugin identities. No live Host was stopped or probed here.

Before implementing a new exclusion design, explicitly settle:

- Scope: which cooperating pshermes-managed entry points share the installation
  identity; treatment/migration of an already-running older managed Host.
- Lifetime: actual Host ownership, wrapper crash, startup reservation/handoff,
  readiness before exposing mutations, and orphan native consumers.
- Mutual exclusion: repair mutation versus startup/publication/startup, not a
  check-then-act gap; no guessed lease expiry or automatic stale-lock stealing.
- Recovery: stale/foreign ownership, PID reuse, lost ownership and uncertain
  process exit must refuse unless a supported stopped-owner proof succeeds.
- Acceptance: concurrent starts, startup versus repair, wrapper/Host crash,
  orphan child, stale record/PID reuse and lost-owner cases; no history mutation,
  automatic restart, fallback or inferred global process absence.

A cooperative lifetime guard is a candidate to design, not an accepted
architecture. The publication fixture's short refresh lock cannot substitute
for it. Owner approval of the concrete design/race tests is required before
implementation, and initial legacy cutover cannot be assumed safe.

## 5. Conditions before product execution

| Gate | Current state | Required next evidence/decision |
| --- | --- | --- |
| SIWC wire/tools and selected admission mechanisms | Offline proofs pass | Product composition, secure Provider registration/setup refusal, native cache/auxiliary scope remain distinct |
| Concurrent central rotation/access distribution | Bounded Windows/process-restart proof passes | Product secret-writer/fencing plan, machine-crash/directory durability and resolve-deadline qualification |
| Own registration/OIDC/returning account | Not implemented | Approved saved-registration design and actual validated identity flow; adversarial offline tests |
| Privacy/background consent/connected-app scope | Not qualified | Notice, controls, user consent policy, branding and release review; no automatic legal acceptance |
| Managed-Host absence | No verified contract | Approve concrete lifetime exclusion/migration/recovery design, then race/crash tests |
| Owner Pi 1.5 | Not qualified | Isolated native compatibility proof/justified version support, or separately approved dedicated managed baseline; never edit the owner's marker to fake success |
| Real provider/entitlement/logout | Not exercised | Explicit operational approval only after prerequisite gates; truthful outcome/revocation reporting |

Do not execute the historical central-auth Tasks 2–4, mark the issue ready, push,
merge, sign in, or deploy on the strength of the completed dummy checks. The next
safe step is approval of the remaining security/lifecycle design, or a separate
Pi 1.5 compatibility investigation. Neither is silently selected here.
