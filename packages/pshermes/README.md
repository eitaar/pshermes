# Local provider prototype

Run `npm ci` in `../pshermes-hermes-adapter` and here, then `node src/cli.js /absolute/path/to/provider.yml`. Run in the foreground, on the account that owns the configuration. The CLI prints its loopback `/v1` address, not a credential. The port and management credential change on each launch. This does not reconfigure an installed harness.

```yaml
connections:
  work:
    baseUrl: https://example.invalid/v1
    apiKeyEnv: MY_UPSTREAM_KEY
  plan:
    baseUrl: https://api.openai.com/v1
    auth: siwc
```

Set `PSHERMES_INFERENCE_KEY` to a random local secret and `MY_UPSTREAM_KEY` to the separate upstream key in the provider process. Give clients **only** the inference key. SIWC uses the existing central store in `.pshermes-auth` beside the YAML. Do not use a real grant to test this prototype. There is no implicit login.

With a running local provider and the Host plugin configured below, open **pshermes → Overview → プロバイダを追加**. Enter a new connection ID, a Base URL (HTTPS or loopback HTTP), and the upstream API key. Registration saves an owner-only `.<config filename>.connection-<id>.json` beside the YAML and activates the connection immediately. The credential is stored locally, not encrypted: protect that directory and its backups. Existing IDs cannot be replaced. Only a model listing is requested; a listing failure or zero chat-capable models does not undo registration. Reopen a conversation's picker to refresh. No Apply is required.

- `GET /v1/models` refreshes the upstream catalogs. Use the **exact returned ID** on inference, for example `work/org/model`. The provider removes only the connection qualifier from the model field before dispatch. A bare ID is never resolved by searching connections. SIWC offers also include the active registration so old selections cannot silently follow a different login.
- All discovered API-key models appear in the chat picker, grouped in dsh under the connection name (a `cmdc` connection heads a `cmdc` group via the internal `pshermes-cmdc` route); SIWC offerings head an `openai` group. Pi and Hermes still list them under `pshermes`, and SIWC offerings always stay there. Recognized upstream endpoints take priority; otherwise pshermes uses Chat Completions without probing inference. SIWC models continue to use Responses. A listing-only outage keeps a previously confirmed choice for the same credential binding. Removal or confirmed credential refusal does not fall back to another offering.
- Relay requests use upstream-native JSON and SSE (no Responses/Chat Completions conversion). SIWC inference requires `store: false`, `stream: true`, and the exact public OpenAI Responses endpoint; no redirects or automatic retries. SIWC accepts a missing `Content-Type` only through the same event-stream validation: truncation is an error, not a completed turn.
- `/admin/status` and `/admin/refresh` require a per-process Host key. Put the configuration in an owner-controlled directory: `.pshermes-provider-host.json` there is a **private** rendezvous file, never an asset, query parameter or client setting. The provider atomically replaces it at startup with owner-only permissions. A stopped provider's key is not valid on a later launch.
- To mount the two owner-only dsh backend routes, set the **Host plugin** option `localProviderDirectory` to that absolute directory. dsh authenticates the owner on exact `connection.fetch` routes: `GET /api/pshermes/provider/status` and `POST /api/pshermes/provider/refresh` (`application/json`, `{}`). Only the Host reads the rendezvous file. This is the backend seam, not a shipped sidebar migration.

## Opt in to the live dsh picker

Stop the target Host for the initial cutover. Keep the existing canonical and native dsh provider ID `pshermes`, its loopback `http://127.0.0.1:<port>/v1` definition, its local inference-key reference, and the existing connection-qualified model ID. Set the adapter row's `localProviderDirectory` to the absolute provider directory. Publish the prepared configuration once while the Host is stopped, then start it. The projection withdraws only the owned stock `pshermes` fields; if unmanaged fields remain on that route, it refuses to publish.

On startup the plugin registers the same provider ID. The Host reads the current port from the private rendezvous and uses the inference key from the adjacent registry `.env` to refresh the sender. The owner's browser asks for a refresh via `GET /api/pshermes/provider/models`; success has an empty response. There is no second catalog in the browser and no session migration. This cutover does not convert bare model IDs to qualified IDs.

## Offline verification

`npm test` uses dummy credentials and disposable directories. The optional native probes start the actual provider CLI against a loopback Responses fixture. Supply the installed runtime paths and run from this package:

| Command | Required paths |
| --- | --- |
| `node probes/run.mjs pi` | `PSHERMES_PI_CLI` (Pi 1.5.2 bundle `dist/bundle/cli.js`) |
| `node probes/run.mjs dsh` or `dsh-siwc` (dummy registration) | `PSHERMES_DSH_ENTRY` (dsh 0.2.2-rc.3 `lib/bin.js`) |
| `node probes/run.mjs dsh-picker` or `dsh-picker-siwc` (dummy registration) | `PSHERMES_DSH_ENTRY`, `PSHERMES_AGENT_BROWSER_BIN` (native CLI), `AGENT_BROWSER_EXECUTABLE_PATH` (Chromium); absolute paths |
| `node probes/run.mjs hermes` | `PSHERMES_HERMES_PYTHON`, `PSHERMES_HERMES_SOURCE` |
| `node probes/pi-zero-models.mjs <pi-cli>` | installed Pi CLI; serves a turn on a row that declares only the default |
| `node probes/hermes-zero-models.mjs <hermes.exe>` | installed Hermes; same acceptance for its rows |
| `node probes/pi-loopback-inference.mjs <pi-cli>` | installed Pi CLI; real Pi → published `models.json` → real Local Provider → fixture upstream, with the inference key never leaving the loopback |
| `node probes/pi-host-composition.mjs <dsh-bin.js> <pi-cli>` | installed dsh and Pi; real Host creates a Pi conversation over its owner-authenticated routes and the turn reaches a fixture upstream through the real provider — no browser |
| `node probes/host-ui.mjs` | installed dsh; a disposable WebUI host with a fixture upstream and a seeded Pi conversation, then prints a single-use URL for a browser |

Each probe owns its temporary home and passes no upstream secret to the harness. It reads the picker data from the provider, switches the same session from A to B, and checks three actual upstream POSTs (A/B/B), one matching tool return, retained history, and the final native answer. The `dsh-picker` lanes use the stock WebUI of an isolated real Host; the other lanes test native harness behavior, not their pickers. Both `-siwc` lanes redirect the provider's pinned public requests to a loopback fixture and reject unsupported request shapes. Real SIWC compatibility, entitlement and migration of an installed profile remain separate gates. Keep the current Apply path.
