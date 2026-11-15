# Observing the context Pi actually renders

Real-WebUI verification of PR #84 on the owner `web` profile, Host `http://127.0.0.1:7450`.

## What was installed

The branch tarball was extracted over `C:/Users/eitab/.dsh/profiles/web/node_modules/@pshermes/hermes-adapter` after backing up the previous `src/` to `%TEMP%/pshermes-84-backup/`. The Host was started with the installed startup CLI (`--profile web --stopped -- --no-open --host 127.0.0.1 --port 7450`).

## Proven: an owned Pi turn records the system prompt

A fresh Pi owned view (`session-pshermes-pi-4d255dd2-…`) was created and asked to reply `CTX-OK`. Reading the session's own events:

```text
event types: …,turn/start,system/message,user/message,session/title,step/start,assistant/message,…
system nodes: 1
system prompt bytes: 121768
starts: "You are a coding assistant running inside pi, a coding agent harness. …"
reply: "CTX-OK"
```

The `system/message` node precedes the owner's `user/message`, which is the order dsh's Trajectory folds. The prompt is the one Pi actually rendered, including its skills and tool descriptions — 121,768 bytes, not a summary.

## Two real defects this found

The first live run recorded no `system/message` at all, and `readSettings()` had no `nativeContext`, while the Pi turn itself succeeded.

1. **`--no-extensions` disabled the new observer.** A managed child loads only the extensions named *after* `--no-extensions`, and the new observer was named before it. The child's own argv confirmed it:
   `--extension pi-change-extension.js --extension pi-context-extension.js --no-extensions --no-mcp --extension pi-auth-extension.js`.
   The observer loaded in a plain child and was silently dropped in a managed one.
2. **`onContext` was never passed to `connectPi`**, so even a report that arrived would have been discarded.

Both are fixed: the argv is now built by an exported `piChildArgs`, observers always follow `--no-extensions`, and `onContext` is threaded through. A behavioural test asserts that every observer named for a plain child is also named in a managed one, and that `--no-extensions` precedes them.

Suite after the fix: 626 tests, 468 pass, 0 fail, 158 skipped.

## Not checked

- dsh's Trajectory rendering the node in a browser. The event and its order are proven; the panel itself was not opened.
- The observer reports once per run. Whether a long multi-step turn needs a per-step update was not investigated.
- Hermes has no equivalent `system/message` record, so its Trajectory header still comes from its own context breakdown rather than this path.
