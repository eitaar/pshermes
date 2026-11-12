<div align="center">

# <img src=".github/assets/pshermes-header.svg" alt="pshermes" width="520">

**Use dsh, Pi and Hermes from the same dsh WebUI**

Choose a harness, pick its model, and work from one composer and session list.

English · [日本語](README.ja.md)

[Install](#install) · [Quickstart](#quickstart) · [Current limits](#current-limits)

</div>

pshermes adds Hermes and Pi conversations to your existing dsh WebUI.
Each harness runs its own agent loop and keeps its native conversation history.
Share a model inventory, provider configuration and managed ChatGPT sign-in across the three.

## Install

Requires Node.js **22.19+ in the 22.x line, or 24+**, an existing dsh WebUI profile,
a provisioned Hermes installation with `hermes serve`, and a managed Pi installation **1.4.0 or newer**.
Pi must also pass the installed schema and RPC compatibility checks.
The [recorded Windows installation](docs/verification/2026-11-12-ordinary-install.md) used npm-installed dsh `0.2.2-rc.1`.

The packages are installed from this repository. From its root, create both tarballs:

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
Both packages are required; installing the adapter alone leaves a missing patch entry.

## Quickstart

Set up the shared configuration before opening a managed conversation.
The commands below continue the PowerShell example with a globally npm-installed dsh:

```powershell
$env:PSHERMES_MODEL_CONFIG_DIR = Join-Path $env:LOCALAPPDATA "pshermes/config"
$pshermesCli = Join-Path $pshermesProfile "node_modules/.bin/pshermes.cmd"
$pshermesDshEntry = Join-Path (npm root -g) "@deepseek-ai/dsh/lib/bin.js"
```

1. Create that configuration directory outside Git. Use the [model inventory template](docs/examples/central-models.yml)
   to write `models.yml` with your actual provider URLs, model IDs, capabilities and native configuration paths.
   Set `defaults.dsh`, `defaults.pi` and `defaults.hermes` to eligible models.
   API-key providers read their named keys from an adjacent `.env`.
   The template's example endpoint must be replaced before use.
2. For managed ChatGPT, declare provider `openai` with `auth: chatgpt`,
   `api: openai-responses` and `baseUrl: https://api.openai.com/v1`, without `apiKeyEnv`.
   Then sign in once. Skip this command for an API-key-only inventory:

   ```powershell
   & $pshermesCli auth login --config-dir "$env:PSHERMES_MODEL_CONFIG_DIR" --consent
   ```

3. Back up the native settings, stop the affected runtimes, and validate before applying:

   ```powershell
   & $pshermesCli --config-dir "$env:PSHERMES_MODEL_CONFIG_DIR" --dsh-entry "$pshermesDshEntry" --profile web --check
   & $pshermesCli --config-dir "$env:PSHERMES_MODEL_CONFIG_DIR" --dsh-entry "$pshermesDshEntry" --profile web --stopped
   ```

   `--check` validates without publishing settings or launching dsh.
   `--stopped` writes the managed settings and launches the selected dsh profile.
   Run this from the project directory you want to work in.
4. Open the WebUI address printed by dsh. In the sidebar's harness menu, choose
   **Hermes**, **Pi** or **DeepSeek Harness**. Pick a model in the composer and send a message.

The harness is always an explicit choice. A model does not switch you to another harness,
and there is no `pshermes` mode or `modelRoutes` table.
The ordinary **New session** action creates a native dsh conversation.

## Conversation controls

| Control | What happens |
| --- | --- |
| Streaming and Stop | Read replies, reasoning and tool output in the shared chat UI; stop the active turn or runtime command. |
| Model and effort | Hermes and Pi offer their configured models and supported reasoning levels. Choosing a different model starts a new conversation; effort-only changes keep the current one. dsh keeps its native model-selection behavior. |
| History | Reopen conversations with the same native harness and identity. Histories stay with their original harness. |
| Skills and commands | Invoke available skills and native runtime commands from the composer. Terminal-only Pi interfaces are not reproduced. |
| Pi questions and changes | Answer supported Pi dialogs in the composer and inspect retained evidence for supported direct file writes and edits. |

## Shared configuration and sign-in

| Setting | Purpose |
| --- | --- |
| `PSHERMES_MODEL_CONFIG_DIR` | Points the dsh process and CLI at the same configuration directory. The adapter row's `modelRegistryDir` can set this explicitly instead. |
| `models.yml` | Defines providers, model capabilities, native reasoning maps and a default model per harness. `exclude` limits which harnesses receive a model. |
| `.env` | Supplies the API keys referenced by `apiKeyEnv`. Keep it outside Git. |
| `.pshermes-auth/` | Stores the managed ChatGPT registrations created by `auth login`. |

Use `auth status` or `auth logout` in place of `auth login` to inspect the redacted account state
or remove local credentials; omit `--consent` for those commands.
Hermes uses its existing home and a native `key_cmd` provider entry to obtain a managed token.
Selecting a managed ChatGPT default leaves Hermes's normal default unchanged;
API-key defaults are projected to its native configuration. Each pshermes conversation pins its own selection.

Apply configuration changes through `--check` and `--stopped` with affected runtimes stopped.
After projection, ordinary dsh startup can load the plugin when it inherits the same configuration directory and required API-key environment.
Only one running pshermes instance may use a configuration directory.

## Current limits

- **Local preview:** Windows has recorded live installation evidence; equivalent end-to-end qualification on other platforms is not established.
- **UI coverage:** context, usage, attachments and rich tool presentation vary by harness. The shared UI does not imply identical capabilities or central permission enforcement.
- **Session boundaries:** cross-harness history migration and Hermes delegation to Pi or dsh remain unfinished. Unknown-outcome turns are not automatically replayed.
- **Optional Pi deletion:** if you install the separate [session deletion plugin](packages/pshermes-session-deletion/README.md), archiving an eligible managed Pi conversation permanently deletes its transcript and retained evidence. It is not part of the two-package install above.

Older design and verification documents describe their individual checkpoints.
For the current selection model, see the [explicit harness decision](docs/adr/0142-the-harness-is-chosen-explicitly.md).

## License

[MIT](LICENSE)
