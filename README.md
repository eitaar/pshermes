# pshermes

**One WebUI for dsh, Pi and Hermes. Pick a model and start working.**

Use your existing dsh WebUI to work with all three harnesses. Choose a model,
and pshermes starts the harness assigned to it in your configuration.

## What you can do

- **Use one interface:** chat with dsh, Pi and Hermes through the same composer
  and session list.
- **Choose by model:** configure each model's harness once, then select the model
  in the composer. You can also choose a harness explicitly.
- **Manage models together:** keep providers, models and routing in one
  `models.yml` inventory, with API keys in an adjacent `.env`.
- **Sign in once:** share a managed ChatGPT sign-in across configured dsh, Pi
  and Hermes routes.
- **Keep native behavior:** each harness runs its own agent loop and owns its
  conversation history. The WebUI displays streamed replies, reasoning and tool
  history, with Stop, supported effort settings, skills and runtime commands.

## Install

You need Node.js 22.19 or later in the 22.x line, or Node.js 24 or later, plus
existing dsh, Pi and Hermes installations. The
[latest recorded installation check](docs/verification/2026-11-12-ordinary-install.md)
used npm-installed dsh `0.2.2-rc.1`.

Follow the [installation guide](docs/install.md) to:

1. From the repository root, build both tarballs with
   `npm pack ./packages/pshermes-session ./packages/pshermes-hermes-adapter`
   and install them into your dsh profile.
2. Load `@pshermes/session` before `@pshermes/hermes-adapter`.
3. Configure your model inventory and sign in with `pshermes auth login` if
   using ChatGPT. Put `auth login` before options such as `--config-dir`.
4. Validate with `--check`, then publish and start with `--stopped`, following
   the [central startup instructions](docs/central-model-configuration.md#installation-and-first-migration).

Both plugin packages are required. The `pshermes` CLI is profile-local under
`node_modules/.bin`; it is not automatically added to your shell's `PATH`.
The guide also covers profile configuration and first-time Hermes setup.

## Quickstart

After completing the installation guide:

1. From the project workspace, start your configured dsh profile through
   `pshermes` with `--stopped`, using the central startup instructions above.
2. Open the dsh WebUI and select **pshermes** in the harness menu.
3. Pick a configured model in the composer and send a prompt. Its assigned
   harness handles the conversation.
4. To use a harness explicitly, select **Hermes**, **Pi** or **DeepSeek Harness**
   in the same menu.

## Current limits

- **Switching starts a new conversation.** Changing the model or harness does
  not move an existing conversation or replay its history into another harness.
  Effort-only changes stay in the current conversation.
- **UI support varies by harness.** File-change cards, context inspection and
  usage statistics do not yet have full parity. Terminal-only Pi interfaces
  are not reproduced in the browser.
- **Configuration changes require stopped runtimes.** Apply model/provider
  changes through the startup CLI; live configuration editing is not supported.
- **Cross-harness task delegation is unfinished.** Direct chat with each
  harness works independently of that planned capability.

See [implementation status](docs/STATUS.md) for current boundaries and the
verification history.

## Roadmap

The next focus is improving the experience across the existing three harnesses:

- Improve tool and file-change presentation across harnesses.
- Close gaps in context and usage information.
- Make installation and configuration easier.

## License

[MIT](LICENSE)
