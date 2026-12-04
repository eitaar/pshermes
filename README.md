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

Add pshermes to an existing dsh WebUI profile as one bundle. Before you start, you'll need:

- Node.js **22.19+ in the 22.x line, or 24+**.
- An installed dsh WebUI profile.
- A working Hermes installation with `hermes serve`.
- A managed Pi installation **1.4.0 or newer**. Its installed schemas and RPC must also be compatible; the version number alone is not enough.

The [Windows installation record](docs/verification/2026-11-12-ordinary-install.md) uses npm-installed dsh `0.2.2-rc.1`.

Install the bundle from a Git address. It is the repository root, and dsh both records it in the
profile's bundle list and applies its layers, so no profile file is edited by hand:

```sh
dsh plugin --profile web add "git+file:///path/to/pshermes"
```

A local `git+file://` address installs the committed tree at the address you name, which is how an
unpublished change is verified; commit first or append `#<commit>`. On Windows the address needs
three slashes, for example
`dsh plugin --profile web add "git+file:///C:/Users/you/src/pshermes"`. Once the repository is public
the same command takes the repository address. Pin `#develop` until the bundle reaches the default
branch; a ref without it installs nothing that mounts:

```sh
dsh plugin --profile web add github:eitaar/pshermes#develop
```

Install the repository root only. The bundle ships `@pshermes/provider`, `@pshermes/session` and
`@pshermes/hermes-adapter` as source and mounts the session row and then the adapter row. A
`packages/` subdirectory installed alone can mount its own row, but the adapter cannot start
without the provider and session packages the root bundle supplies.

## Quickstart

Choose a folder outside Git for your model settings and sign-in information.
This example uses the default location on Windows; the adapter also reads it from
`PSHERMES_MODEL_CONFIG_DIR` or its `modelRegistryDir` setting:

```powershell
$env:PSHERMES_MODEL_CONFIG_DIR = Join-Path $env:LOCALAPPDATA "pshermes/config"
```

Start dsh as usual — this example assumes the `web` profile, installed globally with npm:

```powershell
dsh web --profile web
```

Opening the WebUI, the sidebar's `pshermes` panel shows a **Setup** tab when nothing
is published yet. Edit the local configuration files, then sign in and publish from the dashboard:

0. **Let the dashboard create the store (fresh install).** With no `models.yml` yet, sign in
   and press **設定を作成**. The plugin writes `models.yml` and `.env` for you: the loopback row,
   your ChatGPT account as its one connection, no model rows, and one generated inference key.
   Skip this step if you already have a `models.yml` — see the next step.
1. **Add your models.** Use the [template](docs/examples/central-models.yml) to write
   `models.yml` in the folder above, with your provider URLs, model IDs, capabilities
   and native configuration paths. Choose an available default for each harness with
   `defaults.dsh`, `defaults.pi` and `defaults.hermes`. Put API keys in `.env` in the
   same folder, and reference them by name from `models.yml`. Replace the template's
   example endpoint before using it.
2. **Sign in if you're using ChatGPT.** Set provider `openai` to `auth: chatgpt`,
   `api: openai-responses` and `baseUrl: https://api.openai.com/v1`, without
   `apiKeyEnv`. In the Setup tab (or Overview), use **Sign in** and complete the
   browser authorization — pshermes creates exactly one registration on first
   sign-in. Skip this step if you only use API keys.
3. **Generate and publish your configuration.** In the Setup tab, press
   **Generate and apply configuration**. pshermes validates the plan against the native
   schemas, writes each harness's files, and raises the per-runtime pending holds.
4. **Restart the Host, then apply the runtimes.** dsh adopts the published generation only
   at startup, so restart `dsh web` after publishing. The plugin itself serves the Local Provider
   on the loopback port `models.yml` declares, so nothing else needs starting: no second terminal and
   no `provider.yml`. After the restart the Setup tab is gone
   and the Overview and Runtimes tabs remain. Pi and Hermes keep a
   pending hold until their own runtime picks the files up: in **Runtimes**, press **Apply** —
   Hermes restarts and Pi applies at next spawn, and each hold badge disappears when its
   runtime lands. Later configuration changes go through the same **Runtimes** **Apply** step.
5. **Start a conversation.** Open the WebUI address printed by dsh. In the sidebar's
   harness menu, choose **Hermes**, **Pi** or **DeepSeek Harness**. Pick a model in
   the composer and send a message.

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
| `PSHERMES_MODEL_CONFIG_DIR` | The settings folder used by the plugin. You can also set the adapter's `modelRegistryDir`. |
| `models.yml` | Providers, models, reasoning levels and a default for each harness. Use a model's `exclude` to keep it out of a harness. |
| `.env` | API keys referenced by `apiKeyEnv`. Keep it outside Git. |
| `.pshermes-auth/` | ChatGPT sign-in information saved by the dashboard's sign-in. |

The dashboard's Overview shows your account status without displaying tokens, and its
sign-in and logout manage local credentials. When you change settings, use the
**Runtimes** tab's Apply after stopping the affected harnesses; there is no separate CLI to
check or publish anymore. Managed API keys referenced by `models.yml` are resolved by
the plugin itself from the generation dsh adopted at startup, so the ambient shell
environment does not need them (a newly added central key takes effect after the next
publish and Host restart; a value you store in dsh's own credential settings meanwhile
outranks the projection). Only one running pshermes instance can use a settings folder at a time.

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
- Archiving is dsh's own action and means what it means there: the conversation leaves the sidebar and every artifact stays on disk. There is no in-product permanent delete; remove a Pi transcript by hand if you need it gone.

Older design notes and test records may describe earlier behavior.
The current menu selects the harness directly; there is no `pshermes` mode or `modelRoutes` table.
See the [harness selection design note](docs/adr/0142-the-harness-is-chosen-explicitly.md) for the background.

## License

[MIT](LICENSE)
