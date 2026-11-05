# PR #22 independent-review corrections — 2026-11-05

## Result

Three source-verified findings against `0802faf34d7d5217bb3672fdead595f0ea33e8f1` were reproduced before correction. The corrected version passes **504 tests, zero failures, 10 browser skips (514 total, exit 0)** in one complete version-pinned run. Independent read-only review of the corrections returned **OK with notes**, with no remaining findings; the reviewer did not execute tests.

No merge, real sign-in, deployment or native installation modification is part of this checkpoint.

## Corrections

- **Hermes home preservation:** ChatGPT providers and defaults are projected only into the dedicated authenticated home. The original API-key home retains its default and ownership paths when the central default selects ChatGPT. The regression first showed the River default and provider list being overwritten, then verifies byte-identical original configuration and repeat-publication idempotence. Existing API-key projection remains active; this does not reconstruct settings already overwritten by an older version.
- **Consumer history:** New consumer reservations remove only OS-confirmed exited identities with no outstanding request. Pending launches, live identities and request-owning records remain; unknown OS inspection refuses the operation without mutation. Windows process inspection splits histories larger than 1,024 PIDs into bounded batches, including preexisting oversized histories. Tests cover 1,025 exited records, PID reuse, preserved unsettled requests and unknown inspection, plus actual Windows multi-batch inspection.
- **HTTP resource disposal:** dsh cancels original response bodies before replacing HTTP errors or rejecting invalid successful content types. Regressions cover 401, 429, 500 and non-SSE 200 responses, including terminal-versus-uncertain request settlement.

## Evidence

Local logs are under `.superpowers/reviews/` in the integration worktree:

| Artifact | Result |
| --- | --- |
| `pr22-corrections-focused.log` | 78 passed, zero failures or skips. |
| `pr22-corrections-full.log` | Outer command reached its 3,600-second limit. Log reports 493 passes, three failures and ten skips; no command exit receipt. Hermes legacy Gateway readiness and generated composition timed out. The final `skill.test.js` process reported Windows exit code 3221225794 near command termination. |
| `pr22-timeouts-diagnostic.log` | Both Gateway/composition cases pass unchanged, 2/2. This does not establish their prior timeout causes. |
| `pr22-corrections-full-final.log` | Interrupted after result 465, with no recorded failures, no aggregate totals and no exit receipt. Not acceptance evidence. No test process remained before restarting. |
| `pr22-corrections-resumed.log` / `.exit` | Complete acceptance run: **504 passed, zero failed, ten skipped, exit 0**, 2392141.4072 ms. |

The interrupted logs were retained, not overwritten or combined into a passing aggregate. Only the outer command allowance was extended to 7,200 seconds; product and individual-test timeouts were unchanged. The two transient timeout causes remain unproved; no speculative product fix was applied for them.

The initial reviewer was run with fresh context and supplied the exact committed PR diff. Resuming it for correction review failed because its managed worktree had been removed. A new read-only reviewer inspected `pr22-corrections.diff` and current source; its report is `pr22-corrections-review.md` under subagent output `6702c2c1-36be-479a-8a7e-dd59c962ee0a`.

## Reproduction and limits

Use the same isolated Pi 1.4.0, isolated dsh 0.2.1-rc.5 and explicit unchanged Hermes paths described in [the integration verification](2026-11-04-central-auth-integration.md). Set `PSHERMES_CODEX_CONTRACT=1`, `PSHERMES_PI_CLI`, `PI_MANAGED_INSTALL_ROOT`, `PSHERMES_DSH_ENTRY`, `PSHERMES_HERMES_SOURCE` and `PSHERMES_HERMES_PYTHON`, then run:

```sh
npm --prefix packages/pshermes-hermes-adapter test -- --test-reporter=tap --test-concurrency=1
```

All native authentication contracts are enabled. The ten skips are existing opt-in browser cases. Real login, browser rollout, POSIX ownership and newer Pi/dsh compatibility remain unqualified. Active LSP checks on all eight changed source/test files returned no findings but were inconclusive, not confirmed clean. `git diff --check` passed.
