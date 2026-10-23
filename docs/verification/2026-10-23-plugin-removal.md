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
| Sending in an owned view | **Refused** — `Unknown agent preset: pshermes-hermes-owned`; send button disabled |

Native dsh chat is therefore unaffected, and the plugin's UI and handlers do
register and unregister through the profile rather than surviving removal.

## Owned conversations *are* refused without the plugin

ADR-0136 requires that an owned `pshermes-hermes-owned` conversation must be
refused by native cold activation when the plugin is absent, instead of running
its cached Hermes transcript on dsh. On this pinned build it **is** refused -
by dsh itself, not by our code.

A second disable cycle opened two owned views with the bundle removed:

- the transcript rendered, but the **Send message button was `disabled`**;
- pressing Enter surfaced an explicit error:
  `resume failed for session "…": RemoteError: Unknown agent preset:
  pshermes-hermes-owned (gateway/internal)`;
- no assistant reply, no turn, no Stop button;
- the session log was untouched (same mtime, `lastSeq`, 1 `turn/start`,
  1 `turn/end`, 1 user message, and no trace of the attempted prompt).

The mechanism is in `dsh-api-session-controller`: `resumeObserved` calls
`composeAgent(presetForObservation(...))`, and the preset registry rejects an
unregistered id with `agent-preset/not-found` before any Agent is constructed.
So an unknown preset fails closed at activation, and the cached view stays
read-only. Nothing must be added for this; the earlier "composer was offered"
reading in this note was wrong, and the open path itself never activated an
agent.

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
