<div align="center">

# <img src=".github/assets/pshermes-header.svg" alt="pshermes" width="520">

**Use dsh, Pi and Hermes from the same dsh WebUI**

Switch harnesses without leaving your chat window.

English · [日本語](README.ja.md)

[Install](#install) · [Quickstart](#quickstart) · [Current limits](#current-limits)

</div>

pshermes lets you chat with Hermes and Pi from the dsh WebUI you already use.
Pick a harness in the sidebar, choose a model, and send a message.

Each harness runs the conversation and keeps its own history.
You can keep model and provider settings together, and use one ChatGPT sign-in across all three.

## Install

Add two plugins to an existing dsh WebUI profile. Before you start, you'll need:

- Node.js **22.19+ in the 22.x line, or 24+**.
- An installed dsh WebUI profile.
- A working Hermes installation with `hermes serve`.
- A managed Pi installation **1.4.0 or newer**. Its installed schemas and RPC must also be compatible; the version number alone is not enough.

The [Windows installation record](docs/verification/2026-11-12-ordinary-install.md) uses npm-installed dsh `0.2.2-rc.1`.

From this repository's root, package both plugins:

```sh
npm pack ./packages/pshermes-session ./packages/pshermes-hermes-adapter
```

Install them into your existing profile. This PowerShell example uses the `web` profile:

```powershell
$pshermesDshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }
$pshermesProfile = Join-Path $pshermesDshHome "profiles/web"
npm install --prefix "$pshermesProfile" ./pshermes-session-0.0.1.tgz ./pshermes-hermes-adapter-0.0.1.tgz
```

In that profile's `package.json`, keep its existing `dsh.profile.bundles` entries and
append `@pshermes/session`, then `@pshermes/hermes-adapter`, in that order.
The session plugin must load first. The adapter cannot start on its own.

## Quickstart

Choose a folder outside Git for your model settings and sign-in information.
Continue in the same PowerShell session; this example assumes dsh was installed globally with npm:

```powershell
$env:PSHERMES_MODEL_CONFIG_DIR = Join-Path $env:LOCALAPPDATA "pshermes/config"
$pshermesCli = Join-Path $pshermesProfile "node_modules/.bin/pshermes.cmd"
$pshermesDshEntry = Join-Path (npm root -g) "@deepseek-ai/dsh/lib/bin.js"
```

1. **Add your models.** Create the folder above and use the [template](docs/examples/central-models.yml)
   to write `models.yml` with your provider URLs, model IDs, capabilities and native configuration paths.
   Choose an available default for each harness with `defaults.dsh`, `defaults.pi` and `defaults.hermes`.
   Put API keys in `.env` in the same folder, and reference them by name from `models.yml`.
   Replace the template's example endpoint before using it.
2. **Sign in if you're using ChatGPT.** Set provider `openai` to `auth: chatgpt`,
   `api: openai-responses` and `baseUrl: https://api.openai.com/v1`, without `apiKeyEnv`.
   Then run the command below. Skip this step if you only use API keys:

   ```powershell
   & $pshermesCli auth login --config-dir "$env:PSHERMES_MODEL_CONFIG_DIR" --consent
   ```

3. **Check your settings and start dsh.** Back up the native settings and stop the affected harnesses.
   From the project directory you want to work in, run these commands in order:

   ```powershell
   & $pshermesCli --config-dir "$env:PSHERMES_MODEL_CONFIG_DIR" --dsh-entry "$pshermesDshEntry" --profile web --check
   & $pshermesCli --config-dir "$env:PSHERMES_MODEL_CONFIG_DIR" --dsh-entry "$pshermesDshEntry" --profile web --stopped
   ```

   `--check` only checks: it doesn't write settings or start dsh.
   `--stopped` writes the settings for each harness and starts the `web` profile.
4. **Start a conversation.** Open the WebUI address printed by dsh. In the sidebar's harness menu, choose
   **Hermes**, **Pi** or **DeepSeek Harness**. Pick a model in the composer and send a message.

The menu decides which harness you use. A model available in both Hermes and Pi
runs in whichever harness you choose.
The ordinary **New session** action creates a native dsh conversation.

## Conversation controls

Read replies, reasoning and tool output as they arrive. Use **Stop** to interrupt a turn
or a running harness command.

In Hermes and Pi, choose from your configured models and their supported reasoning levels.
A different model starts a new conversation; changing only the effort keeps the current one.
dsh keeps its own model-selection behavior.

Reopen a conversation to return to the same harness and native history.
You can also invoke available skills and runtime commands from the composer.
For Pi, answer supported questions there and inspect recorded changes from supported direct file writes and edits.

## Shared configuration and sign-in

| Setting | Purpose |
| --- | --- |
| `PSHERMES_MODEL_CONFIG_DIR` | The settings folder used by dsh and the CLI. You can also set the adapter's `modelRegistryDir`. |
| `models.yml` | Providers, models, reasoning levels and a default for each harness. Use a model's `exclude` to keep it out of a harness. |
| `.env` | API keys referenced by `apiKeyEnv`. Keep it outside Git. |
| `.pshermes-auth/` | ChatGPT sign-in information saved by `auth login`. |

Replace `auth login` with `auth status` to check your account without displaying tokens,
or with `auth logout` to remove local credentials. Omit `--consent` for both.

When you change settings, stop the affected harnesses, run `--check`, then apply with `--stopped`.
After that, you can start dsh as usual if it inherits the same settings folder and required API-key environment.
Only one running pshermes instance can use a settings folder at a time.

<details>
<summary>How this fits with your Hermes settings</summary>

Hermes uses its existing home and a native `key_cmd` provider entry to obtain a managed token.
Selecting a managed ChatGPT default leaves Hermes's normal default unchanged;
API-key defaults are also written to Hermes's configuration.
Each pshermes conversation uses the model selected for that conversation.

</details>

## Current limits

This is a local preview. Windows has recorded installation and live-reply checks;
the same end-to-end checks haven't been completed on other platforms.

- Context, usage, attachments and detailed tool views vary by harness. Permissions follow each harness's settings; Pi's terminal-only interfaces aren't recreated.
- Moving history between harnesses and asking Hermes to delegate to Pi or dsh aren't available yet. Turns with an unknown outcome aren't automatically replayed.
- The separate [session deletion plugin](packages/pshermes-session-deletion/README.md) permanently deletes the transcript and retained evidence when you archive an eligible managed Pi conversation. It isn't included in the two packages above.

Older design notes and test records may describe earlier behavior.
The current menu selects the harness directly; there is no `pshermes` mode or `modelRoutes` table.
See the [harness selection design note](docs/adr/0142-the-harness-is-chosen-explicitly.md) for the background.

## License

[MIT](LICENSE)
