# Installing pshermes into an existing dsh WebUI

Install the Local Provider and both plugins into your existing dsh WebUI profile. You choose the harness in the sidebar and the model in the composer. Pi and Hermes each keep their native conversation history.

## 1. Install the packages

Follow the [PowerShell install commands in the README](../README.md#install) from the repository root. Install all three tarballs together. The adapter depends on `@pshermes/provider`. Add only `@pshermes/session` and `@pshermes/hermes-adapter` to the dsh bundle list, in that order.

## 2. Mount the plugin rows

Both packages ship `dsh-layer.yml`, listed under the `dsh.bundle.patch` field. Add them to the
profile's bundle list, session first:

```json
"dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app",
  "@pshermes/session", "@pshermes/hermes-adapter"] } }
```

If your profile uses an explicit patch file, copy the rows into it:

- `pshermes-session` — the harness selector seat; it publishes a conversation only when a
  caller names one, so no session id and no working directory is configured here
- `pshermes-hermes-adapter` — the plugin itself
- the isolate and insert rows in the file, unchanged

Set the adapter row's `modelRegistryDir` and `localProviderDirectory` to the same absolute configuration directory for the setup below. Keep it outside Git. Use your existing Hermes home, managed Pi agent directory and web profile patch.

## 3. Configure the Local Provider

The two YAML files below go in that directory. This example uses an API-key connection called `work`. Replace the upstream URL with your provider's API base URL and replace `work/MODEL_ID` with the connection name followed by an actual model ID from that provider.

**provider.yml** tells the Local Provider where to listen and which upstream to contact.

```yaml
port: 43120
connections:
  work:
    baseUrl: https://example.invalid/v1
    apiKeyEnv: WORK_KEY
```

**models.yml** tells the harnesses how to reach that listener. Replace all three runtime paths with absolute paths for your installation.

```yaml
version: 1
providers:
  pshermes:
    baseUrl: http://127.0.0.1:43120/v1
    api: openai-responses
    apiKeyEnv: LOCAL_INFERENCE
models: {}
defaults:
  pi: work/MODEL_ID
  hermes: work/MODEL_ID
  dsh: work/MODEL_ID
runtimes:
  pi: { directory: 'C:/path/to/pi/agent' }
  hermes: { directory: 'C:/path/to/hermes/home' }
  dsh: { configFile: 'C:/path/to/profiles/web/cordis.patch.yml' }
```

Keep the listener port and the URL in sync. The live catalog supplies model IDs. Use `models` if you need to override a model's capabilities.

Create a random local inference key of at least 16 characters. In the configuration directory's `.env`, set `LOCAL_INFERENCE` to that key. In the PowerShell session that will run the Local Provider, set `PSHERMES_INFERENCE_KEY` to the same value and `WORK_KEY` to the upstream API key. The keys serve different connections.

From the PowerShell session used for installation, run the installed provider in the foreground. This example uses the directory configured on the adapter and the profile variable from the README:

```powershell
$pshermesConfig = Join-Path $env:LOCALAPPDATA "pshermes/config"
& (Join-Path $pshermesProfile "node_modules/.bin/pshermes-provider.cmd") (Join-Path $pshermesConfig "provider.yml")
```

Keep this process running. For ChatGPT, see the [provider connection example](../packages/pshermes/README.md) for the `auth: siwc` connection and use the dashboard to sign in. For each default, use the exact ID returned by the local catalog.

## 4. Publish and start a conversation

1. Open a second terminal in the workspace you want to use. Run `dsh web --profile web` and open the address it prints.
2. In **pshermes**, complete **Sign in** if you use ChatGPT. Initial publication checks the installed schemas and the target profile and Hermes home. Stop a separately running Hermes backend before publishing.
3. In **Setup**, select **設定を生成して適用**. If prompted, restart the dsh Host using the same profile and workspace. Later, when Overview offers **適用**, finish active turns before applying file changes.
4. Select a harness in the sidebar, choose a model and send a message. To refresh after adding an API-key connection through Overview, reopen the model picker.

Only one Host can use the configuration directory at a time. Pi records its default on its local provider entry. Hermes uses the local Responses entry and its Chat Completions companion. The harnesses share the local inference key. The Local Provider handles upstream authentication and ChatGPT token renewal.

See [implementation status](STATUS.md) for the environments and behavior verified so far.
