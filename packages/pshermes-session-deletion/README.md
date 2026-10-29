# Session deletion (pshermes)

Private dsh plugin that gives an archived managed **Pi** conversation a real
deletion, triggered by dsh's own **Archive** action. Derived from
[pshermes-session-deletion](https://github.com/Lzcdebear/pshermes-session-deletion);
see `NOTICE.md` and `UPSTREAM.md`. Not published, and not installed into a
profile merely by being present in this repository.

## Behaviour

Archive stays what dsh already does:

- an ordinary dsh conversation is archived and can be unarchived;
- a **managed Pi conversation** is archived, then permanently removed — its Pi
  transcript, retained change evidence and pshermes mapping — while project
  files, Pi settings and credentials are left alone.

Deletion is coordinated with the adapter (`pshermesSessionDeletion`), which:

1. Requires an archived, inactive, independently owned conversation. Unknown
   outcomes, running work, shared native ids/paths, unsupported transcript
   versions, linked paths and referenced children are refused.
2. Retires the managed runtime and waits for the actual child exit, without
   starting a replacement session or sending a prompt.
3. Persists the intent before deleting anything; a pending intent blocks
   restoration and further mapping writes.
4. Verifies the native transcript again (header, directory, device/inode), then
   unlinks it. A legacy mapping with no recorded path is resolved only by the
   single Pi session named after its native id, and refused otherwise.
5. Removes display history, accounting, cache, retained evidence and mapping,
   then completes the intent and announces removal.

An interrupted run leaves a retryable intent; files already deleted are not
restored. Without the coordinator, Pi deletion fails closed.

## Limits

- Hermes-owned conversations are refused; only Pi is coordinated.
- Sessions with native Pi subagent data are refused until their worker
  lifetimes can be verified.
- Ordinary native dsh deletion keeps upstream's behaviour, including its limits.
- A refused cleanup does not fail the archive; it is logged and the intent stays.

## Integration

The matching `@pshermes/hermes-adapter` build must be deployed with it. Both are
installed from one frozen copy of this repository in the `pshermes-poc` profile;
do not mix repository and installed copies, and never load the upstream plugin
with the same bundle at the same time.

Routes run behind the Host's owner-authenticated `connection.fetch` fence:

- `GET /api/pshermes/session-deletion/inspect`
- `GET /api/pshermes/session-deletion/catalog`
- `POST /api/pshermes/session-deletion/delete`
- `POST /api/pshermes/session-deletion/delete-batch`

## Tests

```sh
node --test test/host.test.mjs
PSHERMES_PI_CLI=<installed pi>/dist/bundle/cli.js \
PSHERMES_DSH_ENTRY=<installed dsh>/lib/bin.js \
  node --test ../pshermes-hermes-adapter/test/pi-deletion.test.js \
            ../pshermes-hermes-adapter/test/pi-deletion-persistence.test.js
```

`test/fixtures/pi-deletion-web.mjs` seeds a synthetic archived Pi session for a
disposable Host; it refuses any other target and never touches user histories.
