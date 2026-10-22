# Hermes Agent resume and Stop (2026-10-22)

## Result

On dsh `0.2.1-rc.2` (upstream pin `687f282`) and Hermes Agent `0.22.2`,
the formal registered-Agent entry continued the same native conversation after
Host replacement. The standard Stop button preserved partial output and showed
**Stopped**, not **Failed**. Ordinary native dsh still answered in the same Host.
This is bounded PoC evidence, not completion of #2/#3/#4 or the MVP.

| Check | Evidence |
| --- | --- |
| Standard composer → formal Agent → Hermes | `session-pshermes-formal-OyS0u4` returned `FINAL-OYS0U4-73`, using native terminal once for `echo FINAL-OYS0U4-73`. No files were modified by the requested command. |
| Native identity across Host restart | Stored ID remained `20261022_213843_906c16`. Host PID changed from `13048` to `15684`; the next prompt did not repeat the marker, and Hermes recalled it exactly. The history gate included the preceding tool call. |
| Standard Stop during generation | A browser observer clicked the real `Stop generating` button after `FINAL-STOP-OYS0U4` appeared in an assistant paragraph. Partial text remained, the button disappeared, and the page contained `Stopped` with no `Failed`. |
| Reload after Stop | Partial output and `Stopped` survived page reload, still without `Failed`. |
| Native persistence validation | The pinned dsh `restoreReleasedV4Artifact` accepted the saved log. Excluding the fixture's initial blocked turn, endings were `completed`, `completed`, `aborted`; exactly one tool call was stored. |
| Session Index after Stop | `pending: false`; stored native identity retained. Only IDs, fingerprint and pending state are stored here, not credentials or conversation text. |
| Ordinary dsh coexistence | Native session `session-1c82368f-1d2b-4998-b432-9f397a834220` answered `FORMAL-DSH-OK`. A later Host restart also answered a fresh `DSH-RECHECK-OK` request through the standard native session path. No native factory replacement or prompt interception was enabled. |

An earlier independent formal session (`session-pshermes-formal-caALGY`)
also recalled its marker after Host restart, stopped without failure UI, and
rendered a terminal echo result. The final session above repeated the important
checks after strengthening the fingerprint to include all gateway-exposed fields.
These real-provider checks consume model quota.

## Implementation and regression checks

- `src/agent.js` uses the Host's own scope and `agentEvents`, registers beside the
  native factory, and explicitly refuses unsupported queue/steer/attachment work.
- `src/runtime.js` separates connection-local IDs from stored IDs. Lazy native
  resume verifies identity, idle state and exposed history before dispatching.
  Unknown prior outcomes, missing mappings on used views and divergence block
  input; there is no transcript replay, replacement conversation or automatic resend.
- `src/mapping.js` uses the public storage-domain service. The real Host exposed
  an initialization bug missed by mocks: domain names require underscores, not
  hyphens. An installed-SDK regression test now exercises that declaration.
- Tests cover Host replacement, divergence, uncertain outcomes, Stop before
  startup, Stop with a prefix, and disposal during backend readiness/admission.
- The adapter layer disables the old prompt router. Its session config repeats
  the required session ID because dsh patch `config` replaces, rather than merges.
- Newly created display-session headers retain the reserved Hermes owner preset.
  Existing headers are not silently rewritten.

Final regression command (Git Bash on this machine):

```bash
PSHERMES_DSH_ENTRY='C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js' \
  node --test packages/*/test/*.test.js
```

**61 passed, 0 failed, 0 skipped.** Without `PSHERMES_DSH_ENTRY`, the installed-SDK
test is explicitly skipped; the remaining tests do not require the global dsh SDK.
JavaScript syntax checks and `git diff --check` also pass.

Active LSP/auxiliary probes checked nine changed source files: three confirmed
clean, three unconfirmed, and three with advisory findings. These are not a
clean-editor claim. Semgrep flags the configurable executable passed to `spawn`;
it is trusted local Host configuration, never prompt text, and no shell is used.
The other findings concern boolean arguments and conditional object spreads.

## Reproduction boundaries and remaining work

The test used the existing `pshermes-poc` profile, with the old installed adapter
row disabled and a separate absolute-source entry inserted. Existing file-package
installs hardlink old files but do not automatically install newly added files;
reinstall the local package before testing its bundled entry. An id-targeted
patch's `name` asserts a name; it cannot rename an existing row.

Both the session publisher and adapter must receive the same fresh verification
session ID and the publisher's `agentPreset: pshermes-hermes-owned`. The temporary
verification entry added one initial blocked turn to make the dedicated session
selectable: dsh hides non-current blank sessions in its sidebar. This scaffold is
not a completed Harness selector/new-session flow. Restarts reused the same ID,
profile and persisted index; no old prompt was resent.

`session.history` is a **display projection**, not a full native transcript API.
Its digest catches exposed text, reasoning, tool arguments and other exposed
fields, but cannot detect changes to raw tool outputs the gateway omits. A native
transcript digest is needed for that guarantee. A count/projection mismatch fails
closed; external-history import/recovery is not implemented.

Not established by these checks: the complete backend crash/backoff and external
owner-loss matrix, credential-gated remote mode, plugin HMR/unload with live native
work, or full effective model/permission/approval controls. The dsh controls do
not prove Hermes' effective settings. Reserved-preset cold activation protection
is not a substitute for an unload regression test. No unrelated conversation,
credential, global permission setting or native source was changed; no global
Hermes stop command was used. Direct Pi selection and Hermes delegation remain
separate milestones.
