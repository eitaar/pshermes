# Central authentication integration — 2026-11-04

## Delivery state

Local implementation, independent product-source re-review and version-pinned offline aggregate verification are complete. The final whole-suite command exited **0: 497 passed, zero failed, 10 skipped, 507 total**, with no cancellations (2401245.9408 ms). This checkpoint is based on `71d292f83494f57591bb4df3bee3488d62230372` and is included in the local integration commit. No push, real sign-in, owner deployment or native installation modification was performed by this work.

The independent re-review returned PASS / OK with notes and found no remaining code issues. Its artifact is `central-auth-final-review.md` under supervisor run `314db9ba-b28b-45fd-a001-fd103b5e8879`. It did not execute tests and correctly left aggregate acceptance to the supervisor. The complete aggregate below was obtained afterward; the last changes are test-fixture setup and its regression, not product-source changes.

## Implemented and exercised

- Central `auth: chatgpt` configuration, non-mutating grant preflight, model/context defaults, guarded startup and stopped account CLI.
- Real `index.apply` with generated native configuration, unchanged Hermes serve, Pi RPC and two concurrent dsh Controller sessions.
- Exactly one central refresh, exact persisted replacement tokens/expiry, access-only request credentials, model/High preservation, logout refusal before history mutation, and verified consumer retirement/ownership release.
- Hermes effective-body validation before leasing/HTTP and terminal HTTP rejection settlement; ambiguous outcomes remain blocked.
- Fresh Windows process-identity batches confined to a locked transaction. No process-information reuse between transactions; authentication deadlines remain unchanged.

The composition's carrier, command registry and Workspace are fixture-local. This does not qualify browser authentication, all Workspace policy, POSIX, real provider availability or production migration. See [account operation instructions](../central-authentication.md).

## Evidence and interrupted runs

Evidence directory: `.superpowers/sdd/2026-11-02-central-auth-integration/` in the integration worktree.

| Evidence | Result / limitation |
| --- | --- |
| `composition.log` | Generated configuration and three-Harness composition: 1/1 passed. |
| `delivery-enabled-current.log` | Interrupted without totals. Composition passed again; Hermes `gateway=false` failed. Preserve this failure. |
| `hermes-loop-final.log` | Focused Hermes rerun: 1/1 passed. Does not establish the earlier failure's cause. |
| `guarded-remainder.log` | Remaining Pi RPC and lifecycle selection: 12/12 passed, no skips. |
| `remainder-final.log` | Interrupted without totals; native Pi change-route test failed. |
| `pi-routes-final.log` | Focused Pi route rerun: 1/1 passed. Earlier failure cause remains unproved. |
| `remainder-tail.log` | 142 passed, four failed, two skipped. Four dsh fixture failures were traced to native version drift and missing tool executor before any model request. |
| `pinned-contracts-final.log` | 60 individual contracts passed against isolated dsh rc.5; outer 800-second deadline ended the run before the last publication case and totals. |
| `publication-last-final.log` | Remaining lost-lock-at-rename publication case: 1/1 passed, no skips. |
| `two-failures-diagnostic.log` | Both original cases pass in fixed-environment diagnostic execution; not proof of their historical causes. |
| `pinned-full-final.log` | Complete first pinned aggregate: 495 passed, one failed, 10 skipped. Original two cases pass. Captured failure identifies Python platform discovery after WMI refusal. |
| `platform-fallback-red.log` / `platform-fallback-green.log` | Forced WMI-unavailable regression fails before fixture setup correction, then passes; native child-process prohibition is separately asserted. |
| `pinned-full-green.log` / `pinned-full-green.exit` | Complete final aggregate: **497 passed, zero failed, 10 skipped; exit 0**. No retries or increased test/product deadlines. |

The earlier test process had exited when inspected after interruptions; no duplicate full-suite process was launched. Earlier individual successful records were not added together as an aggregate. Acceptance uses the one complete final command instead.

The original two failures were in interrupted spec-reporter logs that did not retain their assertion stacks. Their exact historical causes cannot be reconstructed from those records; neither is claimed fixed by the WMI correction. Both now pass in diagnostic and both complete aggregate runs. This is current fixed-version acceptance, not proof that historical flakiness never existed.

## Reproduced fixture defect

The first complete pinned aggregate exposed an independent deterministic boundary defect: Python 3.14 `platform.system()` calls `uname()`; `_win32_ver()` catches WMI `OSError` and falls back to a `ver` subprocess. Native Hermes import triggered that lazy standard-library setup after the fixture's child-process prohibition. The captured stack identifies this exact path.

The fixture now completes `platform.uname()` during disposable standard-library setup, before installing the native audit hook, like its existing asyncio wakeup-pair setup. No native Hermes import occurs before the hook. A forced-WMI-failure test verifies successful native execution with zero forbidden events, then explicitly attempts a subprocess and requires the unchanged audit refusal. No production or installed-native code was changed for this correction.

## External native version drift

During verification, the owner-installed dsh/llm-pi-ai changed from `0.2.1-rc.5` to `0.2.2-rc.1`. The newer package separates the tool executor from `dsh-tools`; the old fixture composition returned `The selected tool executor is unavailable` before HTTP. No product fallback or test assertion was weakened to accept this.

An isolated `dsh-pinned` directory was installed from the existing npm cache using `--offline --ignore-scripts`, pinned to `@deepseek-ai/dsh@0.2.1-rc.5`. Owner packages were not replaced. The final native/legacy/publication selections use its `node_modules/@deepseek-ai/dsh/lib/bin.js`. Pi remains the unchanged 1.4.0 release with a private version marker/junction. Do not interpret rc.5 results as rc.1 compatibility.

The Codex fixture now resolves its adapter through `createRequire(entry)` rather than assuming a globally nested node_modules layout. This affects test lookup only and was exercised by the pinned native contracts.

Five historical Hermes hook tests are explicitly rejected-seam counterexamples: the unchanged native auxiliary/fallback paths do not provide the required authentication boundary. Passing those counterexamples is **not** a native security fix. Product SIWC refusal tests remain distinct and require zero outgoing inference when activation/fallback is unusable.

## Final checks and limits

`git diff --check` passed. All 49 JavaScript source modules and seven source/fixture Python files parse. Package dry-run includes the account CLI and Hermes helper in 55 files and excludes tests, fixtures, node_modules, evidence, `.env` and private state. Active diagnostics on the final three changed fixture/test paths returned no error findings but were inconclusive; no blanket LSP-clean claim.

Run from the worktree with `PSHERMES_CODEX_CONTRACT=1`, `PSHERMES_DSH_ENTRY` pointing to the isolated rc.5 CLI, `PSHERMES_PI_CLI` pointing to Pi 1.4.0 `dist/bundle/cli.js`, `PI_MANAGED_INSTALL_ROOT` pointing to the private 1.4 marker, and explicit unchanged `PSHERMES_HERMES_SOURCE` / `PSHERMES_HERMES_PYTHON`:

```sh
npm --prefix packages/pshermes-hermes-adapter test -- --test-reporter=tap --test-concurrency=1
```

The ten skips are existing opt-in browser cases: six general browser acceptance cases, two change-card browser cases, the composer Stop case and the question composer case. No native authentication contract is skipped. Browser rollout, real login, POSIX ownership, Pi 1.5 / dsh rc.1 compatibility and production migration remain outside this acceptance. No new features, real login or owner rollout are authorized by these results.
