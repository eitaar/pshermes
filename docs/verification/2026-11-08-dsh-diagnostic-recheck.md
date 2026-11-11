# dsh diagnostic retention: offline recheck

## Result

The missing-warning behavior was reproduced again with the existing hash-pinned fixture. No product fix or live operation was performed.

The preceding investigation initially missed retained work: an earlier session had already reproduced this issue and implemented an artifact-only restricted exporter. This run reused the original reproduction instead of writing a competing fixture or logger.

## Existing work recovered

Under `C:/Users/eitab/.pi/agent/sessions/--C--Users-eitab-Documents-js-pshermes--/subagent-artifacts/outputs/`:

- `73b1aa16-91f9-46f9-beec-bcf3d028245d/pr22-dsh-diagnostic-sink-reproduction.md`: original guarded differential and source pins.
- `1bb749e6-2091-43a2-846a-8bc604e6a9bb/pr22-restricted-dsh-exporter-offline.md`: prior artifact-only implementation and offline validation receipt.
- The latter's `pr22-restricted-dsh-diagnostics.mjs` is preview-bound, filters the exact managed diagnostic and writes to an identity-checked existing fd1. It is **not installed** by this run. Its previous report requires review, fresh caller ACL checks and separate authorization for cold guarded startup; the older hot-attachment proposal was superseded.

Read the exporter source and report, but did not rerun its larger suite or establish current operational eligibility. Historical test results are not claimed as fresh evidence.

## Fresh evidence

Directory: `.superpowers/verification/siwc-diagnostic-recheck-ZGO7pp/`.

Copied `offline-dsh-diagnostic.mjs` and its `module-pins.json` byte-for-byte from the original reproduction. Both `cmp` checks passed. Output-relative paths now target only the new directory; no old receipts were overwritten.

Commands:

```sh
node --check .superpowers/verification/siwc-diagnostic-recheck-ZGO7pp/offline-dsh-diagnostic.mjs
node .superpowers/verification/siwc-diagnostic-recheck-ZGO7pp/offline-dsh-diagnostic.mjs
```

Both commands exited 0. Launcher stdout:

```text
PASS: identical managed outcome; only level2 collector retains diagnostic
```

`run-receipts.json` records:

| Condition | Child exit | Default-buffer managed warnings | Additional collector diagnostics | Settlement |
|---|---:|---:|---:|---|
| Default real Cordis | 1, expected absence assertion | 0 | 0 | uncertain, once |
| Same setup with level-2 exporter | 0 | 0 | 1 | uncertain, once |

The child exit 1 is the deliberately asserted reproduction signal, not an unhandled failing suite. The parent requires that exact default outcome and the passing collector outcome.

Both use Node v24.20.0, actual pinned Cordis, current `installDshAuthentication`, both actual SSE observers and an identical synthetic HTTP200 top-level quota-error SSE. Each performs one fake admission and one stubbed fetch. Outward error remains `auth/request-failed`. An info control reaches the default buffer. Application network/process/forbidden-filesystem attempts are all zero after separate intentional guard self-checks. Child stderr and launcher stderr are empty. No dummy directory remains.

The captured diagnostic contains only request/session IDs, `phase:stream`, `terminalSeen:false`, synthetic status200 and the allowlisted quota code. Fixture assertions require exact keys and absence of dummy token/provider-message canaries. This **does not** establish that the historical live request returned HTTP200 or a quota error.

Provenance:

- Script SHA256: `788d44229ed3e59ead3bffbf57ca2bf7d1a01fa377cf77892b23375b72b51985`.
- Pins manifest SHA256: `104cf6d7e12245ad5caa3c60b85795293cf7948fd041a5080b89fd1464b1ca5c`.
- All eight source/package pins passed in both children before application imports.
- Post-run source hashes still matched: dsh-auth `e4ffea181b990d5ff09831c21fbbe2d0b273aec30e6cfb8719c6acdbe05aa1a1`; observer `b416eece039ca8b5aab3aea8f00dc410d4fe3febe81ee96d18788d7c3e9b8cb4`.

Active changed-path diagnostics reported four auxiliary findings on the unchanged standalone fixture: uncaught manifest parsing and three console outputs. They were marked false positives with reasons: corrupt pins must terminate before imports, and sanitized stdout receipts are the intentional CLI contract. No production source was changed to satisfy generic lint rules. Syntax/runtime assertions, not an unqualified clean-LSP claim, support this recheck.

## Next boundary

Do not build another logger. Review the existing frozen restricted exporter and its retained tests, then decide whether its preview-only binding should remain the scope. Separate operational approval and fresh safety checks are required before attachment/startup. A broad logging-level increase is not an acceptable substitute because unrelated errors may contain private data.

The recheck proves why the diagnostic was lost, **not why the original inference failed**. No new login, token refresh, Host inspection/restart, inference, resend, recovery, uncertainty clearing, dependency installation, full suite or SSE compatibility change was performed. Existing dirty worktree files were left untouched.
