# Session deletion with pshermes Pi coordination

Private local derivative of [better-dsh-session-deletetool](https://github.com/Lzcdebear/better-dsh-session-deletetool).
See [UPSTREAM.md](UPSTREAM.md) for the pinned source and changes. Nothing is
installed into a profile merely by adding this directory to the repository.

## Behavior

The existing **Delete conversation** menu/dialog and bulk control are retained.
For a managed Pi conversation, the adapter:

1. Requires an archived, inactive, independently owned conversation. Unknown
   outcomes, shared native IDs/files, unsupported headers and child references
   are refused.
2. Retires the managed Pi runtime and awaits actual child exit, without starting
   a replacement session or sending a prompt.
3. Persists a deletion intent in the existing Pi mapping domain before deleting
   any files. Pending intents prevent lazy restoration and further mapping writes.
4. Claims the dsh persistence writer lock after releasing its own publication,
   verifies the mapped native JSONL header and file identity, and unlinks that
   file. Project files, Pi settings and credentials are not removed.
5. Removes dsh artifacts/accounting/cache, retained change evidence and mapping
   entries, then completes the intent. Incomplete intents stay visible through
   the bulk catalog so the same deletion can be retried after a restart.

Pi deletion is **permanent**, not a trash operation. The confirmation text states
that Pi history, change evidence and mappings are included.

## Deliberate limits

- Pi targets are handled individually. A selection mixing Pi with descendants
  is refused before any item in that selection is removed. Independent bulk
  roots retain upstream's per-root, non-transactional behavior.
- Existing native Pi subagent run directories or dsh child references cause a
  refusal, even when they might be idle. This implementation does not establish
  arbitrary extension worker lifetimes or clean up their artifacts.
- A legacy mapping without a recorded native `sessionFile` must first be opened
  through the updated adapter to verify and record that path, then archived.
- Missing/replaced/linked native files are refused on initial deletion. On retry,
  a missing file is accepted only under an existing verified deletion intent.
- Hermes-owned deletion is refused, rather than deleting only its dsh view.
- Ordinary native dsh deletion retains upstream behavior, including its limits;
  this is not a general safety hardening of upstream's native deletion path.
- A crash does not roll back files already deleted. Retry completes the stored
  intent; it does not fabricate or resend conversation input.

## Integration

The matching repository version of `@pshermes/hermes-adapter` provides
`pshermesSessionDeletion`. Pi targets fail closed when that service is absent.
Deploy the adapter's new modules together; do not copy only `src/index.js`.

This package keeps the upstream package name. **Do not enable both copies.**
A profile using the original package must replace that dependency with this local
package and restart. The user's existing profile has not been configured to do
that by this change. The command-output truncation regression is fixed: related
validation passes 135/135; broader adapter/session/deletion-Host validation passes
284 with zero failures and nine opt-in browser skips. Live rollout still requires
separate approval; these are local worktree results, not deployment acceptance.

All routes run behind the Host's owner-authenticated `connection.fetch` fence:

- `GET /api/better-dsh-session-deletetool/inspect`
- `GET /api/better-dsh-session-deletetool/catalog`
- `POST /api/better-dsh-session-deletetool/delete`
- `POST /api/better-dsh-session-deletetool/delete-batch`

## Tests

```sh
node --test packages/better-dsh-session-deletetool/test/host.test.mjs
node --test packages/pshermes-hermes-adapter/test/pi-deletion.test.js
```

`PSHERMES_PI_CLI` enables the actual Pi RPC exit test. `PSHERMES_DSH_ENTRY`
enables `pi-deletion-persistence.test.js`, which resumes a failed deletion in a
new process using real scratch dsh storage. Neither uses existing user histories.

`test/client-browser.test.mjs` is opt-in and requires an authenticated, disposable
Host with `test/fixtures/pi-deletion-web.mjs`, plus `PSHERMES_AGENT_BROWSER_ENTRY`,
`PSHERMES_BROWSER_SESSION` and `PSHERMES_DELETE_FIXTURE_ORIGIN`. It refuses to run
without the fixture's exact state endpoint/ID and deletes only that scratch target.
