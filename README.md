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

From this repository's root, package the Local Provider and both plugins:

```sh
npm pack ./packages/pshermes ./packages/pshermes-session ./packages/pshermes-hermes-adapter
```

Install them into your existing profile. This PowerShell example uses the `web` profile:

```powershell
$pshermesDshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }
$pshermesProfile = Join-Path $pshermesDshHome "profiles/web"
npm install --prefix "$pshermesProfile" ./pshermes-provider-0.0.1.tgz ./pshermes-session-0.0.1.tgz ./pshermes-hermes-adapter-0.0.1.tgz
```

In that profile's `package.json`, keep its existing `dsh.profile.bundles` entries and
append `@pshermes/session`, then `@pshermes/hermes-adapter`, in that order.
The session plugin must load first. The adapter cannot start on its own. The first
publish also requires a live `pshermes-hermes-adapter` row in the profile's composed
`cordis.patch.yml` — see [mounting the plugin rows](docs/install.md#2-mount-the-plugin-rows);
a bundle list entry alone does not create that row.

## Quickstart

1. [Configure and start the Local Provider](docs/install.md#3-configure-the-local-provider). It connects to your upstream provider and supplies the model list to the WebUI. Choose a default model for each harness. You can leave `models: {}` in the loopback configuration.
2. From the workspace you want to use, start your installed WebUI profile:

   ```powershell
   dsh web --profile web
   ```

3. Open the address dsh prints and select **pshermes** in the sidebar. If you use ChatGPT, use **Sign in** and complete the browser login. On first setup, select **設定を生成して適用** to publish the configuration. Restart `dsh web` when prompted. For later file changes, use **適用** on Overview when offered, after active turns finish.
4. Choose **Pi**, **Hermes** or **DeepSeek Harness** in the sidebar, pick a model in the composer and send a message. The ordinary **New session** action opens a native dsh conversation.

## Conversation controls

Use **Stop** to interrupt a streaming reply or a running harness command. Reopen a conversation to return to its original harness and history.

In an idle Pi or Hermes conversation, select another model to continue with the same history. Resolve any turn with an unknown outcome before switching. Hermes may ask you to confirm an expensive model. The picker also offers the reasoning levels available for the selected model.

Invoke skills and runtime commands from the composer. In a Git workspace, dsh shows file changes for Pi sessions using its own workspace diff.

## Shared configuration and sign-in

Keep the configuration directory outside Git. Set `modelRegistryDir` or `PSHERMES_MODEL_CONFIG_DIR` to that directory. A running pshermes instance holds it exclusively.

| File | What it contains |
| --- | --- |
| `models.yml` | Local Provider URL, defaults for dsh, Pi and Hermes, native configuration paths and optional model capability overrides. |
| `provider.yml` | Local listening port and upstream connections for the Local Provider process. |
| `.env` | Keys referenced by the registry, including the local inference key. |
| `.pshermes-auth/` | ChatGPT sign-in information. Use the dashboard to check account status or log out. |

The harnesses use a shared key to contact the Local Provider. The provider handles upstream credentials and ChatGPT token renewal.

## Current limits

This is a local preview. Windows has recorded installation and live-reply checks;
the same end-to-end checks haven't been completed on other platforms.

- Context, usage, attachments and detailed tool views vary by harness. Permissions follow each harness's settings; Pi's terminal-only interfaces aren't recreated.
- Moving history between harnesses and asking Hermes to delegate to Pi or dsh aren't available yet. Turns with an unknown outcome aren't automatically replayed.
- Archiving is dsh's own action and means what it means there: the conversation leaves the sidebar and every artifact stays on disk. There is no in-product permanent delete; remove a Pi transcript by hand if you need it gone.

See [implementation status](docs/STATUS.md) for verification records and harness-specific limits.

## License

[MIT](LICENSE)
