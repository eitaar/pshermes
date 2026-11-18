# pshermes plan: dsh-web-only installation and startup (remove the pshermes CLI)

Date: 2026-11-18
Design: `docs/superpowers/specs/2026-11-18-dsh-web-only-startup-design.md` (owner-approved 2026-11-18)
Repo: `C:/Users/eitab/Documents/js/pshermes`, branch `feat/webui-dashboard`, base `9ff2b86`.
All production paths under `packages/pshermes-hermes-adapter/` unless noted.

## Global Constraints

- Every task: RED first (failing test on the current tree), then GREEN, then full
  `node --test` from `packages/pshermes-hermes-adapter` with an empty temp
  `HERMES_GATEWAY_LOCK_DIR` (300s ceiling). Report exact totals. NO test deleted,
  skipped, or weakened silently — ports are documented in the task report.
- Scope discipline: only the files the task names. No refactors of untouched code.
  Each report carries a scope section.
- Owner model routing: worker = `mistral-vibe/deepseek-v4-1-flash-1017:max`,
  independent review = `openai-codex/gpt-6.2-astra:high`. The orchestrator
  verifies each finding against code before accepting it (known reviewer
  failure mode: speculative paranoia findings — reject with code evidence).
- Design contracts that bind every task: ADR-0137 Q29 (Active still requires the
  Host restart for dsh adoption), Task 11 CAS no-retry ruling, pending-holds
  generation contract, admission pin contract, redaction/allowlist posture.
- Every bash command in any child run MUST carry an explicit `timeout <secs>`.

## Review Focus

The risky seams, in priority order: (1) the Uninitialized mount must not wire ANY
inference path (dsh auth hook, model routes, agent mounting) while allowing the
dashboard; (2) the first publish must reuse the existing serialized-writer
discipline — no second publish path can appear; (3) lock removal must not leave
two pshermees able to share a configuration directory; (4) deleted-CLI doc claims
must match shipped behavior exactly.

---

### Task 1: Readiness classification (`src/readiness.js`) + overview field

Build `readinessOf(config, deps)`: returns `{ state: 'active' | 'uninitialized' | 'stale' | 'validation', defect? }`
per the design's value rules. Wire it into `index.js::apply()` as the mount
dispatcher:

- `active` → byte-identical current behavior.
- `uninitialized`/`validation` → mount dashboard service + UI banner only; do NOT
  call `openHostAdmissions`' binding, do NOT register model routes, dsh hook, or
  conversation mounting. Plugin takes the startup lock itself (existing acquire path).
- `stale` → same mounts as active EXCEPT raise the new `'startup-drift'` hold kind
  through the existing pending-holds serialized writer (persisted), and keep the
  existing drift refusal (`use the pshermes startup command` wording REPLACED here
  with a dashboard-directed message — this string lives at src/index.js:53-54).

Expose `ready` in the dashboard `GET /overview` response (fixed shape:
`{ state, defect? }`, defect only in `validation`, sanitized string already produced
by the existing defect channel). Update `client.js` to render the banner for
`uninitialized`/`validation` (copy: 設定が未初期化です。ダッシュボードで初期化してください /
validation: show the redacted defect text as-is).

Tests: 4-state classification unit matrix (incl. `modelRegistryDir` unset,
absent/unreadable models.yml, drifting writes, invalid registry); index mount tests
asserting the exact disabled services per state (test/index-dsh-startup.test.js
pattern); overview route shape test; client renders banner states.

### Task 2: Sign-in inside Uninitialized (auth stays reachable)

Change `openHostAdmissions(directory, { required = true } = {})`: when the fresh/
signed-out store makes `auth.binding()` throw `login-required` and `required === false`,
return `{ binding: auth.binding, isConfigured: async () => false, forBinding(...),
bindingInitiallyMissing: true }` WITHOUT a pre-bound authority (forBinding still
verifies identity — it just gets called only after a login exists). `index.js`
Uninitialized/Stale paths call it with `required: false`.

The dashboard `auth/login` + `auth/logout` routes keep working unchanged in these
states (they only need `createAuth`, not the mounted authority). Assert in tests:
- Uninitialized Host: login route returns 200 and the store gains exactly 1
  registration (reproduces fix-27/28 acceptance on the clean path).
- `forBinding` on the not-yet-stored host throws `login-required` (no silent
  admission).
- Active path unchanged (`required` defaults keep old call sites compiling).

### Task 3: Setup publish route (`POST /api/pshermes/dashboard/setup/publish`)

Implement in `dashboard-service.js`, registered ONLY when readiness state is
`uninitialized` or `stale`:

- Preconditions (checked in order): (a) body is `{}` exactly; (b) if the registry
  routes any model to a chatgpt provider → auth status `stored` else 409 with
  existing sign-in copy; (c) `validateNativeConfiguration(plan, dshEntry)` passes
  (native schema preflight — the fail-fast soul moved here); (d) `discoverBackend()`
  is false else 409 with a Hermes-stop instruction line (fixed copy).
- Execution: `publishModelConfiguration(prepareModelConfiguration(dir))` inside the
  SAME serialized writer lock as setPending/clearPending (the BLOCKER #21 pattern);
  stage the dsh activation marker exactly as the engine's apply does so the
  post-restart hold clear keeps working; raise `'model'` holds for any runtime whose
  published content changed (reuse existing raise helpers), then report:
  `{ ok: true, perRuntime: { hermes: 'confirmed'|'applied', pi: 'applied-at-next-spawn',
  dsh: 'pending-host-restart' }, hostRestartRequired: true }`.
- After a successful publish the route is unregistered by state (next overview shows
  active/stale-per-write) — no second publish through this route once active;
  `/apply` remains the only path while running.
- RED evidence: on HEAD the route does not exist (404) — capture. GREEN: full
  sequence incl. marker verification and a per-runtime outcome-parity test against
  engine's values.

### Task 4: Setup tab (client) — Sign-in & Generate flow

`client.js` gains a Setup section (same file/style; the state banner from Task 1
links to it): visible when `ready.state ∈ {uninitialized, validation}` (and a
Re-run variant for `stale` that reuses the same route). Exactly two actions per
design: 「ChatGPT にログイン」 (existing auth/login handler, only shown when the
registry routes any model to a chatgpt provider — expose `needsSignIn` boolean in
the overview `ready` object) and 「設定を生成して適用」 → setup/publish → render
perRuntime outcomes with the existing applied/pending copies (dsh shows the
existing 次回Host再起動時に適用されます line; `hostRestartRequired: true` trades as
that same pending state, no new wording). On 409s render the fixed copies with
retry affordance. No polling changes; one overview refresh after publish.

Component tests mirroring the route matrix; client-browser.test.js pattern for the
exact dt/dd copies if the existing overview pattern covers it (avoid scope creep —
follow how Fix 4 (7a4f49b) tested overview facts).

### Task 5: CLI deletion + openOsBrowser extraction + lock adoption removal

- Move `openOsBrowser` to `src/open-browser.js` (same implementation); switch
  `dashboard-service.js` import. DELETE `src/account-cli.js`.
- DELETE `src/startup.js`; remove `bin` from package.json; scrub
  `PSHERMES_STARTUP_LOCK_NONCE` and the `adopt()` path from `startup-lock.js` +
  `index.js` (plugin always acquires). Keep `openStartupLock.acquire` semantics.
- Derive `PSHERMES_AUTH_HELPER` inside the Host: index.js computes the helper path
  from its own module location (`import.meta.url`-based, works from
  `~/.dsh/profiles/web/node_modules` install) and the Hermes config write keeps
  receiving the same absolute path. Verify with a fixture that the derived path
  equals what the launcher previously injected (compare with the backup
  deployment's plan output or the ownership manifest's recorded helper path).
- Fail-fast string at index.js:53-54 replaced by the dashboard-directed message
  (from Task 1) — assert the exact new copy.
- Port tests: guarded-startup / startup-lock adopt-path tests move to
  acquire-only behavior; backend-startup keep (they test the engine not the CLI);
  discovery of remaining `src/startup.js` imports must be empty (grep in the task).

### Task 6: Docs — ADR-0145, ADR-0144 strike, README ×2, central-authentication.md

- New `docs/adr/0145-dsh-web-only-startup.md`: records CLI removal, the three-plus-one
  mount states, that plugin-manager/`pnpm add` + `dsh web` is the sole install/start
  path, and the unchanged Active/restart contracts (references ADR-0137 Q29,
  ADR-0140, ADR-0144).
- ADR-0144: remove the "CLI forms keep working unchanged" retention clause and its
  follow-ups; point account operations to the dashboard only. One commit with 0145.
- README.md + README.ja.md: rewrite Install/Quickstart to: (1) dsh plugin manager or
  `pnpm add` local tarball into profile, (2) `dsh web`, (3) dashboard Setup → sign in
  → generate configuration → restart Host. Remove every `pshermes` CLI invocation
  (`--check`, `--stopped`, `auth ...`). Keep dsh CLI usage (`dsh web`) untouched.
- `docs/central-authentication.md`: replace the CLI command block with the dashboard
  flow description; note store bootstrap still mkdirs on first status (unchanged).
- STATUS.md: new section at top describing the slice result and this deploy state.

### Task 7: Sequential verification + handoff report

Full-suite + fresh disposable profile browser acceptance (issue #90 harness):
tarball install into a disposable profile (pnpm add path is acceptable per design),
start `dsh web`, assert: Setup visible when uninitialized; dashboard login creates
exactly one registration; generate configuration publishes; restart activates dsh
facts; drift simulation shows the Stale banner + hold. Write
`docs/verification/2026-11-18-dsh-web-only-startup.md` with the exact checks,
screenshots optional but evidence text mandatory. Update STATUS.md verification
paragraph. No deploy to the owner profile (that remains an explicit owner decision).

## Review plan

Per task: independent scoped review (astra high) with common-sense bar; whole-slice
final review at the end. Findings verified by the orchestrator before any fix round;
fix rounds capped at 3 with escalation to the owner if a round exceeds the cap.

## Deployment (owner-gated, AFTER slice acceptance)

The live profile at `~/.dsh/profiles/web` is signed-out with wiped credentials and
`commandcode` removed from models.yml; the deployed adapter is pre-fix-28 (backup
`hermes-adapter.bak-20261118-001302` exists). Deployment of this slice replaces the
adapter and lands the whole flow: no CLI exists anymore, so the owner starts the
Host with `dsh web` and signs in from the dashboard.
