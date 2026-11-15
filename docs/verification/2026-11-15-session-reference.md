# Resolving an `@` citation into a native prompt

Real-WebUI verification of PR #83 (`hootl-62-session-reference`, head `1963230`) on the owner `web` profile, Host `http://127.0.0.1:7430`.

## What was installed

The branch tarball was extracted over `C:/Users/eitab/.dsh/profiles/web/node_modules/@pshermes/hermes-adapter` after backing up the previous `src/` to `%TEMP%/pshermes-62-backup/`. Repository and installed `src/session-reference.js` matched at SHA-256 `8f4ab30b15503430f62317cdba65f1a038b4c92a7f2d0d041f1f42e94b93db58`.

The Host was started with the installed startup CLI (`--profile web --stopped -- --no-open --host 127.0.0.1 --port 7430`).

## Proven: the citation reaches the native prompt

Two fresh Hermes owned views were created. The source view was told to remember a distinctive code. The citing view then received:

```
@[Source](dsh-session:InNlc3Npb24…) Repeat the code from the cited conversation verbatim. If you cannot see it, say NO-REF.
```

Three independent observations agree:

1. **The durable session keeps the owner's text.** The citing session's `user/message` rows contain both the original `dsh-session:` URI and a separate `source.kind === 'session-reference'` row carrying the rendered block.
2. **The rendered block carries the cited content**, including the marker: `{"label":"Source","sessionId":"…","conversation":[{"role":"user","text":"Remember this code exactly: MARKER-…. Reply with just OK."},{"role":"assistant","text":"OK"}]}`.
3. **Hermes itself received it.** Reading `C:/Users/eitab/AppData/Local/hermes/state.db` read-only (`messages` where `session_id` is the mapping's `storedId`, newest active `user` row) shows a 636-byte prompt containing both `<referenced-sessions>` and the marker.

The mapping's `storedId` was resolved from `C:/Users/eitab/.dsh/storages/pshermes_hermes.json`, so the row inspected is the one this view actually drives.

## Not proven: the model uses the cited content

Both runs, the model answered `NO-REF` while its prompt already contained the marker. This is not a delivery defect: observation 3 shows the text was present in the native request. Whether a given model attends to a fenced, clearly-labelled untrusted snapshot is a model-behaviour question, and `gpt-6-luna` did not.

This limitation is worth stating plainly in the PR rather than claiming the feature "works": the citation is delivered exactly, and it is not silently dropped, but it is not guaranteed to be honoured.

## Incorrect intermediate results, kept for the record

Three earlier verification attempts failed for reasons in the harness script, not the product:

- `session/list` answers `{items}`, not `{sessions}`; the first run found zero owned views.
- `session/prompt` requires the whole request under `args.request`; a flat `args` answered `gateway/arguments-invalid`.
- `session/events` takes `{request:{address:{kind:'session',sessionId}}}`; `{request:{sessionId}}` failed boundary validation.
- The canonical URI is `base64url(JSON.stringify(sessionId))`, not `base64url(sessionId)`. Building it the second way makes `parseSessionReferenceText` throw `SESSION_REFERENCE_INVALID_REFERENCE`, which the adapter correctly refuses as an undelivered message.

That last one is the useful finding for future work: a malformed citation fails closed. It never sends a prompt that merely looks as if the conversation were included.
