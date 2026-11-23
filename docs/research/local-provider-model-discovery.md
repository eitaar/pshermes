# Can pshermes add a model without copying native config?

Baseline: pshermes develop f13b35bf931916751a29ea194514d830580ec63e. These are isolated native mechanism probes, not product acceptance or an applied design.

| Native target | Experiment | Limit |
|---|---|---|
| dsh 0.2.2-rc.3 | Mounted real Cordis and dsh-llm. A test LlmAdapter registered once for pshermes reads a loopback GET /v1/models in listModels. Returned A, then A+B on the second GET after mutating server data; llm/models-updated delivered in-process; resolveModelInfo returned B. | Not the stock llm-pi-ai adapter, browser or stream. Its stock discovery.ts explicitly only returns candidates. Native dsh-client-ui-model-selection/src/client/service.ts:55 subscribes to the remote event and refreshes the catalog. |
| Pi 1.5.2 | Created ModelRuntime with in-memory auth, modelsPath:null and no startup network refresh. Re-registered the same test provider with A then A+B. getAvailableSnapshot returned the two exact lists synchronously. | Test supplies definitions, not HTTP discovery. dist/modes/rpc/rpc-mode.js:386-406 reads this snapshot for both set_model and get_available_models; neither triggers a fetch. The running child needs a registration/update path before set_model. |
| Hermes d923a5eb48 | Disposable HERMES_HOME with one provider row; a loopback /v1/models returned only A. Native switch_model with an explicit custom provider accepted an unlisted B unchanged and returned the same endpoint. One non-loopback name resolution attempt was blocked. | Switch resolution, not UI enumeration, Gateway activation, or inference. Native discovery can persist its own cache; this is different from pshermes distributing configuration. |

Current pshermes [Pi and Hermes catalogs](../../packages/pshermes-hermes-adapter/src/index.js) use activeFor(...).catalogFor(...), not the provider HTTP list. [Snapshot](../../packages/pshermes-hermes-adapter/src/configuration-snapshot.js) derives model and effort choices from adopted registry entries. [Configuration projection](../../packages/pshermes-hermes-adapter/src/model-configuration.js) turns Hermes discovery off. Reuse central validation, eligibility and capability metadata even if model-file publication goes away. See also the [Hermes upstream regression](https://github.com/NousResearch/hermes-agent/blob/d923a5eb48/tests/hermes_cli/test_model_switch_user_provider_slug_verbatim.py) and [Pi provider interface](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/custom-provider.md).

Next acceptance check: use a scratch Host and fake upstream, record native config hashes/PIDs, open all three conversations before adding B, change only the central catalog, select B through each picker and observe B on both the streaming request and tool-result continuation with the same session ID. No restart or config distribution. This does not by itself qualify SIWC payload shaping, account isolation or migration of old persisted identities.

## 2026-11-20 follow-up: throwaway relay

The Pi RPC probe re-registered its extension from a control file and ran its local tool. In the dsh and Hermes drivers, the native stream returned a function call, but **the driver constructed the tool result**. Hermes accepted an unlisted ID; that is not picker discovery. These probes established useful runtime seams, not three production tool loops. They also did not establish separation of client and upstream credentials (the fixtures reused the dummy bearer). The historical report is under `%TEMP%/pshermes-probe/`.

## 2026-11-21: provider package, native tool loops

**Pi 1.5.2, dsh 0.2.2-rc.3 and Hermes `d923a5eb48` passed** against the [actual provider CLI](../../packages/pshermes/README.md#offline-verification), with a disposable home and a fake Responses upstream per run. The upstream exposed only A until its first inference request, then added B. Each driver read the new list from the provider; none supplied a tool result on the model's behalf.

| Runtime | How the existing conversation selected B |
| --- | --- |
| Pi | Re-registered the extension provider from the new list, then called `session.setModel` on the same AgentSession. No `models.json` or `auth.json` appeared. |
| dsh | Updated the in-memory profile backing the same pi-ai adapter, emitted `llm/models-updated`, then called `agent.model.select`. The native tool executor ran the tool. |
| Hermes | Passed the listed ID to native `switch_model`, applied its result to the same `AIAgent`, and submitted the next turn with the first turn's returned history. The temporary `config.yaml` was unchanged. The I/O guard refused unrelated bundled plugins. |

All three upstreams observed exactly **A → B → B**: first reply, tool call, then continuation with the matching call ID and the value returned by the tool's single invocation. Each request used the upstream bearer, distinct from the harness's key. Each runtime returned `offline complete`.

All 13 provider package tests passed, with no skips. The adapter's ordinary regression suite ran in an isolated home without opt-in native contract flags: 1,117 passed, 0 failed, 159 skipped (1,276 total). Skips do not count as acceptance.

This tests native selection and tool execution with API-key authentication. It does not test discovery by opening a browser picker, incremental rendering before EOF, real SIWC payload acceptance, or live dsh Host management. Keep the existing Apply route.

### Real dsh Host: reopening the stock picker did not show B

In an isolated dsh 0.2.2-rc.3 `web` profile, the browser sent a prompt on `fixture/probe-a` and displayed the fake upstream's reply. The stock composer picker listed only A. After closing the picker, we added B **only to the fake upstream** and confirmed that the running provider's authenticated `GET /v1/models` returned both `fixture/probe-a` and `fixture/probe-b`.

Reopening the picker in the same conversation still showed **only A**. There were zero additional upstream listing requests during reopen. The before/after screenshots were byte-identical; the browser document, session ID, Host and provider processes, and hashes of all 10 monitored configuration files were unchanged. No Apply, reload, restart, synthetic catalog event or adapter update was used. The stock client's `ModelCatalogDirectory.load()` reuses a ready catalog; the stock Host adapter's `listModels()` reads its configured snapshot. The in-process probe above supplied the update that the live integration does not yet deliver.

The authenticated browser also read the Host's provider status (200); the same Host endpoint without authentication and the provider admin status with only the inference key both returned 401. This checks status reads, not management writes or real SIWC. Evidence: `%TEMP%/pshermes-picker-evidence-D2pyek/run-KlwwKE/{report.json,before.png,after.png}`. B could not be selected in this UI, so no B turn was sent.

### 2026-11-21: refreshing a route already owned by the stock adapter

**Implementation gate: blocked on the tested paths.** A disposable dsh 0.2.2-rc.3 Host ran one stock `llm-pi-ai` registration with a local `pshermes` route and an unrelated `neighbor` route. The provider CLI listed A+B. The owner could read management status, but the proposed production picker refresh route returned 404 (expected 204). A separate fixture-only handler exercised the following operations; it was not a product endpoint.

| Operation on the existing Host | B visible / usable by `prepareCall`? | Side effect |
| --- | --- | --- |
| Emit `llm/models-updated` without changing the adapter | No; A only, `UNKNOWN_MODEL` for B | Event invalidation alone cannot add a model. Registering the same route again was rejected with `DUPLICATE_ADAPTER`. |
| `entry.fiber.update(next, true)` (no save) | Yes / yes | Profile bytes were unchanged, but four adapter topology events fired. The unrelated route was absent during at least one event. |
| Restore A, then `entry.update({config: next})` | Yes / yes | No topology event or immediate file change, **but B entered the raw settings**. Changing only the neighbor's display name through the native settings service subsequently wrote B into the profile patch. |

An immediate file hash and a successful model lookup are therefore insufficient. Both setter experiments used only disposable settings. Neither was adopted, no B inference was sent, and no browser/tool-loop success is claimed. A separate pshermes-owned route registered at startup is a candidate, **not** a verified repair or a migration of the stock route. Keep the existing routes and real profiles untouched.

Evidence: `%TEMP%/pshermes-picker-evidence-sz2DUY/run-SCt773/report.json`. The fixture driver and plugin remain in the isolated worktree under `.superpowers/sdd/2026-11-21-dsh-provider-picker/{stock-gate,gate-plugin}.mjs`.

## Same-ID startup cutover: Host verified

The owner approved a one-time, stopped-Host switch of the existing local `pshermes` route to the plugin. It does not replace a live adapter, create a second provider ID or change dsh itself. When `localProviderDirectory` is configured for that route, publication omits the owned stock fields while retaining the dsh default. Unmanaged fields on the withdrawn route must be migrated explicitly.

In a disposable real Host, calling the owner refresh endpoint returned an empty **204**. After an upstream-only addition, the production sender listed `fixture/probe-a` and `fixture/probe-b`, and native `prepareCall` on the unchanged provider ID resolved B. The unrelated provider stayed registered and the profile patch did not change. Anonymous Host status and inference-key-only provider admin calls returned **401**. Evidence: `%TEMP%/pshermes-picker-evidence-xLBiYI/run-QbDhip/report.json`. This Host-only check does not count as browser selection.

## Warm dsh stock picker: browser verification

`node probes/run.mjs dsh-picker` starts a disposable dsh 0.2.2-rc.3 Host, the provider CLI, Chromium and a fake Responses upstream with separate local/upstream keys. Only the regular WebUI sends prompts or selects a model. The fixture plugin registers one harmless tool; it cannot change the catalog.

| Check | Observed |
| --- | --- |
| Before wiring picker-open | A answered. Reopening after the upstream added B timed out waiting for the B row: one listing and one inference POST in total. |
| After wiring picker-open | A stayed checked; B appeared enabled and unchecked. The unrelated model stayed selectable. |
| After clicking B | The same conversation received the final answer. Exact upstream POST models: **A, B, B**. B received the earlier A turn and the matching tool-call output from one real execution. |
| No migration during the turn | Same Host, provider, browser document and session. All **11** tracked configuration hashes stayed unchanged; no Apply or restart. |
| Teardown | An initial run passed the UI assertions but exited nonzero on Windows `EBUSY` deleting the temporary home. The strict probe now reports PASS only after the browser closes and the home has been removed; the rerun exited zero. |

Regression checks with the cutover in place: provider **13/13**; adapter **1,121 passed, 0 failed, 159 skipped** in a disposable home. The native dsh sender probe also passed, including removal of B and refusal before dispatch.

This qualifies the stock dsh picker on the isolated API-key/Responses route. It does not qualify a live SIWC account, Chat Completions in the browser, Pi/Hermes pickers or an installed owner profile.

## 2026-11-22: dummy SIWC from the stock dsh picker

Both `node probes/run.mjs dsh-siwc` and `node probes/run.mjs dsh-picker-siwc` exited zero after cleanup. They used a disposable registration. Only the provider process redirected its pinned OpenAI models and Responses requests to a loopback fixture; no real login or inference was performed.

The stock picker kept A selected when B appeared. After an explicit switch, the upstream received **A, B, B** with the fixture bearer. The B requests preserved both user inputs and A’s reply; the continuation contained the matching result from exactly one native tool execution. The final answer appeared in the same browser conversation without Apply, reload or restart. All 11 monitored config hashes were unchanged. This also exercised a valid SSE response without a `Content-Type`; the relay tests separately rejected truncation and an explicit non-SSE type.

After removing dashboard model editing, a separate disposable Host showed Overview and Runtimes without returning raw registry data; all nine retired HTTP operations returned 404. The check did not click sign-in or Apply. Provider tests: **14 passed**. Adapter: **1,018 passed, 0 failed, 159 skipped**. The Pi, Hermes and dsh API-key native probes still passed. None of these results establishes real-account SIWC compatibility or migrates a daily profile.

## 2026-11-22: Pi picker refresh (PR #98 working tree)

Both Pi picker surfaces first failed discovery: after a warm A turn and an upstream-only addition of B, the pshermes WebUI's Pi catalog route returned only A, and standalone Pi 1.5.2 `/model` reported "Model catalogs refreshed." without contacting the listing. The minimal fix is pshermes-side only: an opt-in Pi extension (`packages/pshermes-hermes-adapter/src/pi-local-models.js`) registers a `pshermes` `refreshModels` hook that reads `GET /v1/models` through the existing shared parser (`discoverProviderModels`), and the WebUI passes the open session's `sessionId` to the existing `/api/pshermes/pi/models` route so the catalog is read from (and refreshed in) that conversation's own Pi child via the existing RPC channel (`pi-rpc.js` IPC, no new HTTP surface, no polling). A transient listing failure keeps the last verified in-memory list; a 401 clears it; a successful A-only listing removes B; models.json and Apply are untouched. Selection still goes through the existing per-session `set_model`, which requires exact snapshot membership, so a row is only shown when the child can actually send it.

Verified in isolation (dummy upstream, API key, no inference beyond the fixture's free fake Responses, no daily settings): the standalone terminal Pi 1.5.2 `/model` (conhost + @xterm/headless) and the pshermes WebUI's Pi-owned picker both show B after reopen with A staying checked, and an explicit B selection in the same conversation drives one native tool execution whose value returns to B and appears in the final answer (A/B/B on the wire). Native session, child PID and all 11 config hashes stayed unchanged; browser, Host, provider and terminals were closed and fixtures removed. Evidence: `%TEMP%/pshermes-pi-picker-evidence-GUHHdp/{run-A9MIjt,terminal-s7PGJa}`. Terminal-`/model` refresh reuses the standard background `refreshModelCatalogs`; the WebUI refresh asks only the addressed child and never starts, recovers or refreshes one that is not already ready. Adapter suite after the fix: **1,020 passed, 0 failed, 159 skipped**. Hermes picker refresh remains unstarted and gated on this Pi pass, per the user's sequencing.
