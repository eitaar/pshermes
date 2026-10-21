# Agentless WebUI PoC verification (2026-10-21)

Scope: Issue [#3](https://github.com/eitaar/pshermes/issues/3), not the full MVP. Pinned dsh `0.2.1-rc.2`, source commit `687f282`. Tests use the `pshermes-poc` profile; this is a separate plugin composition, **not a separate DSH storage home**. Only `session-pshermes-poc` is addressed by the PoC send endpoint.

## Executed checks

| Check | Result and evidence |
| --- | --- |
| Empty agentless session appears in the sidebar | **Not by default.** Workspace membership alone is insufficient: DSH hides unselected blank sessions. The initial browser DOM had no `data-row-key="session:session-pshermes-poc"`. |
| A nonblank agentless session appears and can be opened | **Pass.** An explicit display fixture appended a blocked turn without input delivery or a model step. The DOM then contained that exact row, clicking it set `aria-selected="true"`, and Chat opened. |
| Browser composer → plugin Host → native Chat display | **Pass.** Sent `接続確認 2026-10-21` through the PoC textarea and button. The standard Chat view displayed `PoC echo (no LLM): 接続確認 2026-10-21`. No replacement conversation view was necessary. |
| History after Host restart | **Pass after the fix below.** Restarted the Host, opened the same session from the sidebar, and the same response remained. A second send (`再起動後の送信確認`) produced its fixed echo. |
| No native dsh Agent for the PoC session | **Pass for this bounded check.** The diagnostic fixture reported `agentAvailable:false`, including after the first echo had been persisted. The handler refuses an identity with a live Agent and calls only Session/query/flush APIs, not agent create/resume/send. This does not verify Hermes. |
| Ordinary session composer | **Pass for presentation/routing only.** Clicking New Session restored the native model selector, permissions control and native Send button. The PoC textarea was absent there. No native dsh inference turn was submitted. |
| Authentication and session boundary | **Pass.** Real endpoint returned 401 without credentials, 403 for an untrusted Origin, and 400 for an authenticated request naming `ordinary-dsh`. |
| Browser errors | **Pass for tested interactions.** The browser error list was empty after send and restart. |

The local regression suite has 18 tests for lifecycle cleanup, resume-marker durability, input validation, session isolation, concurrent send refusal and unknown outcomes. `gpt-6.1-sol:high` reviewed the change; its encoded-body-size finding was reproduced and fixed with a regression test (JSON escaping can expand valid text sixfold).

Native dsh inference regression, plugin disable/HMR teardown, multi-owner concurrent output, keyboard audit, and streaming remain **not tested**. Harness selection and Hermes/Pi adapters are not implemented. Issue #3 stays open.

## Working public seams

- `ctx.sessions.prepare/enter/announce` and `ctx.sessionPersistence.create/open/read/append/flush`: the agentless session and its write handle.
- `ctx.sessionQuery.readSession`: read the live log through the public query service.
- `workspaceRegistry.resolveByPath/create` and `workspace.attachSession`: workspace membership, **not** a visibility guarantee for empty sessions.
- `ctx.connection.fetch.register`: owner-only POST `/api/pshermes/poc` on the existing authenticated `/api` carrier, with the existing Host/Origin fence. No second server or authentication system.
- Browser `dsh.client` manifest plus `exports["./client"]`, the published `window.__ModuleLoader__.load` bundle format, and `ctx.slots.inject/register('conversation.composer')`. The selector matches only the PoC session ID.
- Standard `user/message` and `assistant/message` events render in the existing Chat view. The deterministic assistant is explicitly identified as `pshermes-poc/fixed-echo-no-llm`; it is not Hermes output or a new agent loop.

Pinned sources: `packages/client/ui-workspace/README.md` (blank-row policy), `packages/api/session-controller/src/list.ts:applySessionListMetadata`, `packages/core/session/src/index.ts:Session.constructor` (unpublished resume marker), `packages/core/agent-loop/src/index.ts:appendUnstoredSuffix` (same storage obligation), and `packages/client/connection/src/rpc.ts` (shared Fetch routes). Upstream paths refer to [commit 687f282](https://github.com/deepseek-ai/deepseek-harness/tree/687f282).

## Bug found by the real restart check

Restoring a session can append `session/end-seed` before publication. That event never emits `session/event`; the previous plugin flushed only the already-stored prefix. The next live append therefore failed with `expected 3 at index 0, got 4`, and the visible test turn disappeared on restart.

The plugin now enters the prepared session, reads its live log, appends only the suffix after the stored count, flushes it, and then announces the session. A regression test failed before this change and passed afterward. The same real fixture flush then succeeded, and its events survived another restart. This is a concrete persistence correction, not proof that all recovery cases work.

## Reproduce locally

From the repository root, using the already-created `pshermes-poc` profile:

```powershell
npm --prefix packages/pshermes-session test
$env:PSHERMES_POC_CWD = (Get-Location).Path
dsh --profile pshermes-poc --patch "$PWD/packages/pshermes-session/fixtures/sidebar-probe-layer.yml" --no-open --host 127.0.0.1 --port 0
```

Prerequisite: install the local package into **that profile**, not the user's `web` profile, using `dsh plugin --profile pshermes-poc add "file:$PWD/packages/pshermes-session"`. When adding source files to a previously installed `file:` package, removing and re-adding that dependency was needed; `add --force` alone left new files missing in this environment.

Open the locally printed login URL without sharing its token. Close the native Get started dialog without changing provider credentials. In the `pshermes` workspace select Untitled (or the first test message, after a send). Use **PoC message → Send PoC message**. The fixture adds at most one blocked display turn and never sends a native prompt; omit the fixture overlay on subsequent restarts to check persisted visibility.

Do not use the native model/permission controls to imply the PoC invokes a model. The custom composer states that the echo uses no Hermes or LLM. Token URLs and browser cookies are not included in this report or fixtures.
