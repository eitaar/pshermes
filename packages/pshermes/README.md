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

- `GET /v1/models` refreshes the upstream catalogs. Use the **exact returned ID** on inference, for example `work/org/model`. The provider removes only the connection qualifier from the model field before dispatch. A bare ID is never resolved by searching connections. SIWC offers also include the active registration so old selections cannot silently follow a different login.
- Only known chat offers are selectable. Listed SIWC account models use Responses. For an API-key catalog this prototype recognizes explicit `supported_endpoints` containing `/v1/responses` or `/v1/chat/completions`. ID-only entries remain available in management status, not in the chat list; no name guessing or `chatModels` override. A listing-only outage keeps a previously confirmed choice for the same credential binding. Removal or confirmed credential refusal does not fall back to another offering.
- Relay requests use upstream-native JSON and SSE (no Responses/Chat Completions conversion). SIWC inference requires `store: false`, `stream: true`, and the exact public OpenAI Responses endpoint; no redirects or automatic retries. A truncated SIWC stream is an error, not a completed turn.
- `/admin/status` and `/admin/refresh` require a per-process Host key. Put the configuration in an owner-controlled directory: `.pshermes-provider-host.json` there is a **private** rendezvous file, never an asset, query parameter or client setting. The provider atomically replaces it at startup with owner-only permissions. A stopped provider's key is not valid on a later launch.
- To mount the two owner-only dsh backend routes, set the **Host plugin** option `localProviderDirectory` to that absolute directory. dsh authenticates the owner on exact `connection.fetch` routes: `GET /api/pshermes/provider/status` and `POST /api/pshermes/provider/refresh` (`application/json`, `{}`). Only the Host reads the rendezvous file. This is the backend seam, not a shipped sidebar migration.

## Offline verification

`npm test` uses dummy credentials and disposable directories. The optional native probes start the actual provider CLI against a loopback Responses fixture. Supply the installed runtime paths and run from this package:

| Command | Required paths |
| --- | --- |
| `node probes/run.mjs pi` | `PSHERMES_PI_CLI` (Pi 1.5.2 bundle `dist/bundle/cli.js`) |
| `node probes/run.mjs dsh` | `PSHERMES_DSH_ENTRY` (dsh 0.2.2-rc.3 `lib/bin.js`) |
| `node probes/run.mjs hermes` | `PSHERMES_HERMES_PYTHON`, `PSHERMES_HERMES_SOURCE` |

Each probe owns its temporary home and passes no upstream secret to the harness. It reads the picker data from the provider, switches the same session from A to B, and checks three actual upstream POSTs (A/B/B), one matching tool return, retained history, and the final native answer. The catalog glue in the probes is not an installed UI. Real SIWC service compatibility, entitlement and live Host/browser integration are separate gates; keep the current Apply path until then.
