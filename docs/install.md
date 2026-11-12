# Installing pshermes into an existing dsh

pshermes is a dsh plugin plus one CLI entry point. It gives the dsh WebUI three things:

- a model picker that offers dsh, Pi and Hermes models, and starts the harness a model maps to
- one managed ChatGPT sign-in shared by those harnesses
- Pi and Hermes sessions that behave like dsh sessions (questions, skills, runtime commands, change cards, deletion)

Nothing else is required: no launcher, no second dsh installation, no ownership store.

## 1. Install the package

From the repository:

```text
npm --prefix packages/pshermes-session pack
npm --prefix packages/pshermes-hermes-adapter pack
npm install --prefix <profile-dir> path/to/pshermes-session-0.0.1.tgz path/to/pshermes-hermes-adapter-0.0.1.tgz
```text

Both packages are needed: `@pshermes/session` inserts the harness-selector seat and
`@pshermes/hermes-adapter` patches it. Installing the adapter alone fails composition with
`patch: entry "pshermes-session" not found`.

The tarballs have no runtime peer on dsh itself; they depend on `openid-client` and `yaml` only.

## 2. Mount the plugin rows

Both packages ship `dsh-layer.yml`, listed under the `dsh.bundle.patch` field. Add them to the
profile's bundle list, session first:

```json
"dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app",
  "@pshermes/session", "@pshermes/hermes-adapter"] } }
```

If your profile uses an explicit patch file, copy the rows into it:

- `pshermes-session` — the harness selector seat
- `pshermes-hermes-adapter` — the plugin itself
- the isolate and insert rows in the file, unchanged

## 3. Choose a configuration directory

The plugin reads its configuration from `modelRegistryDir`, falling back to
`PSHERMES_MODEL_CONFIG_DIR`. Point it at a directory you own, for example
`%LOCALAPPDATA%\pshermes\config`. The directory holds:

- `models.yml` — the model/provider inventory
- `.env` — adjacent keys for any provider that needs one
- `.pshermes-auth/` — the managed ChatGPT credential store (created on sign-in)
- `.pshermes-startup/` — the startup lock

Projected native configuration (Pi `models.json`, Hermes `config.yaml`, the dsh profile patch) is
written by the startup CLI, not by the plugin.

## 4. Sign in once

```text
pshermes --config-dir <dir> auth login --consent
pshermes --config-dir <dir> auth status
```

`auth login` opens the browser and stores the ChatGPT credential in `<dir>/.pshermes-auth`;
`auth status` prints the redacted registration without tokens. The plugin reads that same store at
request time and the credential never leaves it except as an access token for one managed request.

Then check the projection before starting anything:

```text
pshermes --config-dir <dir> --dsh-entry <path-to-dsh-entry.js> --profile <profile> --check
```

`--check` validates the projection without publishing anything or starting dsh.

## 5. Start dsh

Start dsh the way you normally do. The plugin takes the startup lock in the configuration directory and
releases it on dispose. Two instances against one configuration directory are refused; a lock whose
holder is gone (a crash, an aborted sign-in, a reboot) is taken by the next start without any repair
command.

Two facts about the first start:

- **Start dsh inside the workspace you want the pshermes seat to live in.** dsh attaches a session only
  to the workspace of the cwd it was created in, and refuses a stored session whose cwd has moved. If
  that happens anyway, the error names the session id and the directory to remove.
- **A Hermes route needs a provisioned Hermes home.** `runtimes.hermes.directory` must be your normal
  Hermes home, and the projected home (`<config>/generated/hermes-chatgpt`) must be provisioned once:

  ```text
  HERMES_HOME=<config>/generated/hermes-chatgpt hermes pm repair
  ```

  Without it `hermes serve` refuses to start there ("no dependency environment is committed for this
  install") and the Hermes route has no backend. The gateway binary is `hermesBinary`,
  `PSHERMES_HERMES_BIN`, the packaged `%LOCALAPPDATA%\hermesin\hermes.exe` when it exists, or
  `hermes` from `PATH`.

## What pshermes does not do

- It does not track whether a managed request completed remotely. If a turn's outcome is unknown, the
  harness reports it; decide yourself whether to send again.
- It does not protect the credential store with ACL verification. The store is an owner-only file inside
  your own configuration directory.
- It does not replace dsh's own model selection: a model outside the routing table stays a native dsh
  selection.
