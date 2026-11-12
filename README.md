<div align="center">

# <img src=".github/assets/pshermes-header.svg" alt="pshermes" width="520">

**One WebUI for dsh, Pi and Hermes.**

Pick a model. Its configured harness handles the conversation.

English · [日本語](README.ja.md)

[Install](#install) · [Quickstart](#quickstart) · [Current limits](#current-limits)

</div>

pshermes extends your existing dsh WebUI with model-based routing to dsh, Pi and
Hermes. Assign each model a harness once, then work from the same composer and
session list. Each harness keeps its native agent loop and conversation history.

## What you can do

- **Choose by model:** select a configured model and start a session with its
  assigned harness, or choose a harness explicitly.
- **Configure providers once:** keep providers, models and routing in one
  `models.yml` inventory, with API keys in an adjacent `.env`.
- **Share a ChatGPT sign-in:** use one managed sign-in across configured dsh,
  Pi and Hermes routes.
- **Use familiar controls:** stream replies, reasoning and tool history; stop
  generation, select supported effort settings, invoke skills and run native
  commands from the WebUI.

## Install

Requires Node.js 22.19+ in the 22.x line, or 24+, and existing dsh, Pi and Hermes
installations. The [recorded installation check](docs/verification/2026-11-12-ordinary-install.md)
used npm-installed dsh `0.2.2-rc.1`.

Follow the [installation guide](docs/install.md) for the profile and runtime setup:

1. From the repository root, build the two plugin tarballs:

   ```sh
   npm pack ./packages/pshermes-session ./packages/pshermes-hermes-adapter
   ```

2. Install both into your dsh profile. Load `@pshermes/session` before
   `@pshermes/hermes-adapter`.
3. Configure your model inventory. For ChatGPT routes, run `pshermes auth login`,
   with `auth login` before options such as `--config-dir`.
4. Follow the [central startup instructions](docs/central-model-configuration.md#installation-and-first-migration):
   validate with `--check`, then publish and start with `--stopped` while the
   affected runtimes are stopped.

The installed CLI is in your profile's `node_modules/.bin`; add that directory
to `PATH` or invoke it by its full path. The installation guide also covers
first-time Hermes provisioning.

## Quickstart

After setup, open the dsh WebUI:

1. Select **pshermes** in the harness menu.
2. Pick a configured model in the composer.
3. Send a prompt. The assigned harness runs the conversation.

To choose a harness directly, select **Hermes**, **Pi** or **DeepSeek Harness**
in the same menu.

## Current limits

| Action or feature | Current behavior |
| --- | --- |
| Change model or harness | Starts a new conversation; existing history stays with its original harness. Effort-only changes keep the current conversation. |
| Inspect changes, context or usage | UI support varies by harness. Full parity and terminal-only Pi interfaces are not available. |
| Edit model/provider configuration | Requires stopped runtimes and the startup CLI; live configuration editing is not supported. |
| Delegate between harnesses | Unfinished. Direct chat with each harness works independently. |

See [implementation status](docs/STATUS.md) for verification details and remaining
acceptance work.

## Roadmap

- Improve tool and file-change presentation across the existing three harnesses.
- Close gaps in context and usage information.
- Simplify installation and configuration.

## License

[MIT](LICENSE)
