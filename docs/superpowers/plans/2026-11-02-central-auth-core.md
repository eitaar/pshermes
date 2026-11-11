# Central Authentication Core Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline. Owner delegated implementation decisions and waived intermediate questionnaires.

**Goal:** Deliver the central authentication Module (login, verified returning identity, protected persistence, serialized refresh, account selection, redacted status and logout), without activating a Host or native consumer.

**Architecture:** One central Module with private filesystem and SIWC adapters. Public callers use status/login/resolve/logout; native publication/lifetime admission remain the next integration stage, not silently implemented by this core.

**Tech Stack:** Node ESM, node:test, openid-client pinned 6.8.8; Windows ACL and POSIX owner-only files.

**Spec:** ../../research/2026-11-02-auth-optimization.md

## Global Constraints
- No real authentication, inference, owner configuration, installed-package modification, push or rollout.
- One active registration; retain inactive records without refreshing them. Failed login preserves the current record.
- Refresh tokens never leave central storage except token/revocation requests; resolve returns access-only data.
- Twelve-second noninteractive operation budget; ten-minute login limit. No stale-lock stealing or ambiguous refresh replay.
- Default transport pins OpenAI HTTPS endpoints; temporary IPv4 loopback callback. State, nonce, PKCE, signature, issuer, audience, expiry and returning subject are mandatory.
- Source remains private until Host/CLI lifecycle integration is delivered. No readiness claim for the three Harnesses.

## Review Focus
1. Malformed/foreign callbacks must not mutate the active registration or leak secrets.
2. Concurrent refreshers must store exactly one rotating tuple; an ambiguous response/write must never replay the old refresh token.
3. Restart, file corruption, unsafe permissions, lost locks and externally changed state must refuse, not return cached credentials.
4. Cancellation or a delayed login must not resurrect credentials after logout/account change.
5. Revocation failure must clear local tokens with honest remote-unconfirmed status while preserving registration identity.

## Task 1: Protected transactional store
**Files:** create src/central-auth-store.js and test/central-auth-store.test.js in packages/pshermes-hermes-adapter.
**Interface:** openAuthStore(directory) -> read(), transaction(fn,{signal}), withLogin(fn,{signal}); transaction supplies state and commit(next). Empty state has version, stable hostId, generation, active and registrations. All errors use redacted auth/* codes.
- [x] Write one failing persistence test, run RED, implement owner-only atomic storage, run GREEN.
- [x] Add refusal/locking/fencing tests vertically: corrupt data, unsafe paths, competing transactions, lost lock, changed file and interruption.
- [x] Verify actual Windows ACLs and cold reopen, not an in-memory substitute.

## Task 2: Central lifecycle
**Files:** create src/central-auth.js and test/central-auth.test.js.
**Interface:** createCentralAuth({directory, provider?, now?, bootId?}) -> status/login/resolve/logout. provider and clock are private test seams. login takes an onAuthorization callback to present the temporary system-browser URL; no shell/browser launching.
- [x] RED/GREEN stored login/status through public Interface, exact saved registration and access-only resolve.
- [x] RED/GREEN concurrent expiry, exact rotating tuple, durable attempt refusal, failed/cancelled login, generation conflict, returning selection and inactive preservation.
- [x] RED/GREEN logout success/failure, no secret diagnostics, boot-change refusal and disabled identity-only grants.

## Task 3: Verified provider and loopback
**Files:** create src/siwc-auth-provider.js and test/siwc-auth-provider.test.js; update package.json/package-lock.json.
**Interface:** provider.login({registration,hostId,onAuthorization,signal}), refresh(record,signal), revoke(record,signal). Default real transport is never invoked by tests; offline HTTP responses and generated signing keys exercise actual OIDC validation.
- [x] RED/GREEN signed new/returning login with a real ephemeral loopback listener and fake OpenAI fetch transport.
- [x] RED/GREEN wrong state/nonce/signature/issuer/audience/subject/client ID, cancellation, oversized/malformed responses and fixed endpoint restrictions.
- [x] RED/GREEN refresh/revocation wire fields, scopes and safe errors; no static secrets or dependency ambient resolution.

## Task 4: Regression and review
- [x] Run all new suites; run repository default suite with isolated pinned Pi1.4 selection if needed, preserving native guards.
- [x] Run changed-path diagnostics, diff checks and package-content checks; document exact exclusions.
- [x] Perform one independent review and fix important findings regression-first. No tool-failure workaround that launches another CLI.

## Scope ruling
The immediately preceding agreed next step was the central Module. Completing this plan does not mean the later Host ownership, native adapters or UI are finished. Those need their own actual-transport acceptance and must not be claimed as delivered. The owner requested continuous execution of this step; no further choice questionnaire is required.
