# Real Pi capture to stock dsh change-route probe

## Result and boundary

An isolated combined fixture now uses real Pi operation evidence to populate a
diagnostic provider behind unchanged installed dsh summary/diff route handlers.
A second Node process recreates the Cordis services, reloads trusted scratch JSON
and returns the same historical responses after the current file has changed.

This joins the earlier two mechanism probes. **It is not deployed product
integration or a real Host restart.** The adapter's ordinary per-tool projection
is deliberately unchanged and still has no `tool/result.meta`. The test asserts
this gap rather than claiming native rich tool cards already work.

Files:

- `packages/pshermes-hermes-adapter/fixtures/pi-change-routes.mjs`
- `packages/pshermes-hermes-adapter/test/pi-change-routes.test.js`
- Shared disposable child setup: `fixtures/pi-file-observer-client.mjs`
- Existing scripted native extension: `fixtures/pi-file-observer-extension.js`

No dependency was installed. No dsh source, installed package, product runtime,
owner workspace/configuration or existing conversation was changed.

## Executed path

1. Start pinned Pi 1.4.0 RPC with a fresh temporary workspace, configuration and
   native-session directory. Reuse the offline scripted provider/operation-level
   observer from the [native capture probe](2026-10-25-pi-native-file-observation.md).
   This isolation intentionally excludes the owner's installed extension stack;
   it is not an acceptable production observer-loading shortcut.
2. Run ten real direct tool calls over three turns. Feed live start/end events
   into the repository's unchanged `createProjection`. Collect before/after from
   the actual RPC result details and compare those with Pi's real JSONL results.
3. Combine each path's first before-state and final after-state, checking that
   intermediate evidence is continuous. Compare using the installed `diff`
   dependency; no new diff engine or dependency is added.
4. In a non-Git workspace, the isolated original dsh observer has no summary for
   these event sequences. A diagnostic plugin-owned provider supplies retained
   comparisons; other identities delegate to the original observer unchanged.
   Publish fixture `workspace/changes` events only for nonzero net changes.
5. Invoke the real registered summary/diff handlers. Check their public response
   shapes, missing-index/identity 404s and cancellation behavior.
6. Dispose the live Cordis scopes. Save scratch evidence and projected events,
   change today's file to unrelated content, and launch another Node process.
   Fresh stock services/routes read the saved evidence and reproduce the same
   historical responses without reading today's file as a diff source.

The shared child setup was extracted from the existing native probe so the two
fixtures use identical isolated Pi launch/cleanup logic. Existing native capture,
limit, denial, concurrency and error assertions continue to run separately.

## Assertions

| Turn | Applied operations | Net turn result |
| --- | --- | --- |
| Basic | Existing one-line file overwritten, overwritten again, disjoint edit, no-op write | One file, `+3 -1`; not the sum of intermediate diffs |
| Revert | Edit and inverse edit, overwrite and restore original turn-start content | Zero changed files; no extra summary announcement |
| Parallel | Native same-file write then queued edit | One new file, `+1 -0` |
| Replay | Later unrelated current-file content, new PID and new Cordis services | Identical saved summary/diff handler responses |

The fixture uses small LF-terminated text cases. This does not establish the full
newline/literal-path/partial-outcome matrix required by spec #9. The separate
native observer probe covers additional input/error cases, not their dsh UI.

## Checks

With `PSHERMES_DSH_ENTRY` and `PSHERMES_PI_CLI` pointing to the pinned installed
CLI entries (dsh 0.2.1-rc.3 and Pi 1.4.0):

```sh
node --test packages/pshermes-hermes-adapter/test/pi-change-routes.test.js \
  packages/pshermes-hermes-adapter/test/pi-file-observer.test.js \
  packages/pshermes-hermes-adapter/test/native-changes.test.js
node --test packages/pshermes-hermes-adapter/test/*.test.js
```

The three focused tests passed with zero skips in about 7 seconds. The adapter
package suite passed **180/186, zero failures, six skips**, about 20 seconds.
Those skips are five authenticated browser tests and the opt-in isolated Pi
question browser fixture. The two Pi fixtures passed again after diagnostic
error handling was adjusted. Syntax and `git diff --check` passed. Active LSP
probing found no TypeScript errors; auxiliary unchecked-parse findings were fixed.
A repeat LSP check left one file unconfirmed on its silent recheck. Remaining
informational hints and fixture `console.log` warnings are not a whole-workspace
clean claim.

## Still required before delivery

- Explicit owner decision on proposed workspace confinement and 1 MiB-per-side /
  8 MiB-per-turn capture limits. Earlier claims that `continue` approved these
  policies were incorrect; diagnostic fixture settings are not product approval.
- Production observer identity/policy/redaction compatibility, robust capture
  failure and filesystem-race behavior, and whole encoded RPC bounds.
- Real adapter metadata mapping and native rich per-tool presentation.
- Bounded validated production persistence, write-before-announcement ordering,
  session/event reconstruction, crash handling and ownership isolation. Scratch
  JSON here is trusted fixture data, not a production storage implementation.
- Actual Loader wiring, Connection authentication, native-chat coexistence,
  browser file/diff controls, page reload and a full idle Host restart.

The fixture stubs Connection route registration and unrelated services, as the
[earlier composition probe](2026-10-25-pi-change-presentation-contracts.md) did.
It does not call the current-file open route or start an authenticated HTTP server.
No acceptance checklist item is checked solely from this mechanism result.
