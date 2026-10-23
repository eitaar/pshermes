# Removing the adapter bundle from the profile (2026-10-23)

Answers MVP #3's last unverified criterion: disabling/removing the plugin must
unregister its UI/handlers and leave native dsh chat usable. Real Host, same
owned `pshermes-poc` overlay, commit `a815714`, dsh 0.2.1-rc.2 / 687f282.

## Method

The adapter is one bundle: it inserts its host row *and* contributes the client
entry, so disabling only the host row would leave the client bundle injected.
The profile's `dsh.profile.bundles` list was therefore edited directly
(`package.json` backed up first) to drop `@pshermes/hermes-adapter` — the same
effect as `dsh plugin remove`, without pnpm churn. The Host was stopped only
after an idle check and a PID/command-line ownership check, then restarted on
the same overlay and storage; the bundle was restored the same way afterwards.

## Result with the bundle removed

| Check | Result |
| --- | --- |
| pshermes brand mark / mode trigger in the sidebar | Absent (0 elements) |
| Requests to `/api/pshermes/*` | None |
| Native branding restored | Yes |
| New Session identity | Plain native `session-2b312205-55f1-4ce7-b358-0cad7a16a788`, no pshermes routing |
| Native dsh reply | **Pass** — `NATIVE-OK-B32C35` from river/DeepSeek-V4.1-Flash-1017 |
| Owned view rows still listed in the sidebar | Yes (`session-pshermes-*` are ordinary saved sessions) |

Native dsh chat is therefore unaffected, and the plugin's UI and handlers do
register and unregister through the profile rather than surviving removal.

## Owned conversations are *not* refused without the plugin

ADR-0136 requires that an owned `pshermes-hermes-owned` conversation must be
refused by native cold activation when the plugin is absent, instead of running
its cached Hermes transcript on dsh. That does **not** hold on this pinned build.

Opening `session-pshermes-model-816b1032-7035-4aec-a100-1ae38a140bdf` with the
bundle removed produced:

- the same display session id, with a normal composer and a model button;
- no alert and no preset error;
- the standard interrupted-turn notice ("turn finished … closed when DSH restarted");
- no new bytes in the session log (mtime and header unchanged, header preset
  still `pshermes-hermes-owned`).

Nothing was sent in that state, so whether a turn would actually run on dsh is
**unverified** — but the UI offered a usable composer where the ADR expects a
refusal. No enforcement path was found inside our code either: the plugin that
would refuse is exactly what is removed. The blank-draft fallback
(`dsh-client-ui-workspace` retrying `createNamed` without the preset on
`agent-preset/not-found`/`invalid`) explains *creation*, not this open path, so
the exact mechanism for opening an unknown-preset session is still unconfirmed.

Treat this as an accepted-risk gap, not a passing check: while the plugin is
removed, owned conversations must be considered openable and possibly runnable
by dsh. A real mitigation needs a native refusal hook (or a runtime that never
has the plugin removed) — neither exists here.

## Restore

Bundles restored, Host restarted on the same overlay:

- mode trigger and pshermes wordmarks back (1 trigger, 2 marks);
- the owned view reopens in its own conversation with the settings panel;
- the crash checkpoint is still shown as **結果未確定 / 自動再送しません** with the
  saved prefix, and the model seat reads `Select model` because the settings
  route reports recovery-required rather than a confirmed model.

## Notes

- Two Hosts on one overlay collide on the session write lease
  (`SessionAlreadyOwnedError`), which silently degrades pshermes-session
  activation. Stop the previous owned Host before relaunching; the launcher's
  readiness deadline alone does not prove the new Host is the only one.
- Transient driver/results: `%TEMP%/pshermes-disable-*`. No product code changed;
  no credentials or authentication URLs are recorded here.
