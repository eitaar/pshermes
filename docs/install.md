# Installing pshermes into an existing dsh

pshermes is a dsh plugin. It gives the dsh WebUI three things:

- a model picker that offers dsh, Pi and Hermes models, and starts the harness a model maps to
- one managed ChatGPT sign-in shared by those harnesses
- Pi and Hermes sessions that behave like dsh sessions (questions, skills, runtime commands, change cards, archive)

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

- `pshermes-session` — the harness selector seat; it publishes a conversation only when a
  caller names one, so no session id and no working directory is configured here
- `pshermes-hermes-adapter` — the plugin itself
- the isolate and insert rows in the file, unchanged

## 3. Choose a configuration directory

The plugin reads its configuration from `modelRegistryDir`, falling back to
`PSHERMES_MODEL_CONFIG_DIR`. Point it at a directory you own, for example
`%LOCALAPPDATA%\pshermes\config`. The directory holds:

- `models.yml` — the model/provider inventory
- `.env` — adjacent keys for any provider that needs one
- `.pshermes-auth/` — the managed ChatGPT credential store (created by the first status read or sign-in)
- `.pshermes-startup/` — the startup lock

Projected native configuration (Pi `models.json`, Hermes `config.yaml`) is written by the plugin's
publish step (the Setup tab on an uninitialized/stale mount, or the Overview's Apply when settings
are pending), never by hand. dsh's profile patch is not projected: pshermes writes nothing into it,
and dsh keeps the default model you choose in its own picker.

There is no model-to-harness routing table. A harness carries every model whose
`native.<harness>` mapping enables it, and `defaults.<harness>` names the model a new conversation
starts on:

```yaml
defaults:
  pi: gpt-6-luna
  hermes: gpt-6-sol
  dsh: gpt-6.1-sol
```

The harness is therefore chosen explicitly (the brand menu, or
`POST /api/pshermes/<harness>/sessions`), and the harness decides which models and reasoning levels
it accepts. The shared ChatGPT credential and the shared model inventory are unaffected: every
harness projects the models it declares from the same `models.yml`.

A dsh default also selects a picker group, which a stable model id does not state: a ChatGPT-backed
model is published in the shared plan group, while an API-key connection gets its own. Declaring no
models at all leaves nothing to ask, so declare the ChatGPT connection you use as a default under
`providers:` in this file — `openai: { baseUrl: "https://api.openai.com/v1", api: openai-responses,
  auth: chatgpt }` — or keep the registration-qualified id pshermes migrated from, which still names
its connection. API-key defaults need no declaration: their group is the connection the id names.

## 4. Sign in once

```text
dsh web --profile <profile>
```

Open the pshermes dashboard and use its sign-in (it opens the browser with explicit
consent) to store the ChatGPT credential in `<dir>/.pshermes-auth`. The Overview shows
the redacted registration without tokens, and logout removes local credentials. The
plugin reads that same store at request time and the credential never leaves it except
as an access token for one managed request. With the CLI gone there is no second
surface for account operations.

Then publish from the dashboard's Setup tab: its publish checks the projection and
validates installed Pi/dsh schemas before writing anything. Restart the Host so dsh
adopts the published generation.

## 5. Start dsh

Start dsh the way you normally do. The plugin takes the startup lock in the configuration directory and
releases it on dispose. Two instances against one configuration directory are refused; a lock whose
holder is gone (a crash, an aborted sign-in, a reboot) is taken by the next start without any repair
command.

Two facts about the first start:

- **Start dsh inside the workspace you want the pshermes seat to live in.** dsh attaches a session only
  to the workspace of the cwd it was created in, and refuses a stored session whose cwd has moved. If
  that happens anyway, the error names the session id and the directory to remove.
- **Pi and Hermes get one loopback row each, and nothing per model.** pshermes writes
  `providers.pshermes` pointing at the Local Provider (`http://127.0.0.1:<port>/v1`) plus the
  harness default; Hermes additionally gets the `pshermes-chat` companion because it needs a Chat
  Completions row beside the Responses one. Pi's row names its default model, because Pi's CLI drops
  a provider row that declares none. dsh needs no row at all: pshermes registers its provider in the
  Host at runtime, seeds dsh's default once through dsh's own configuration editor, and leaves the
  profile patch alone after that. No credential helper and no `key_cmd` are installed: the
  harnesses hold one shared inference key and the upstream tokens stay inside the Local Provider
  process (ADR-0147). Your `model.default` and every other provider stay yours.

### Serving dsh behind Cloudflare Access

If the app opens but `/manifest.webmanifest` redirects to the Access login page, inspect the manifest link in the served HTML. dsh `0.2.3-alpha.3` omits `crossorigin="use-credentials"`, so the browser requests the manifest without the Access cookie. Apply [the one-line HTML patch](patches/dsh-0.2.3-alpha.3-manifest-credentials.patch) from the installed `@deepseek-ai/dsh-web-frontend` package directory (`patch -p1 < /path/to/the.patch`). Reload the page and check the manifest request returns JSON, not a login page. Recheck the HTML after dsh upgrades; no Access bypass or CORS exception is needed.

## What pshermes does not do

- It does not track whether a managed request completed remotely. If a turn's outcome is unknown, the
  harness reports it; decide yourself whether to send again.
- It does not protect the credential store with ACL verification. The store is an owner-only file inside
  your own configuration directory.
- It does not replace dsh's own model selection: a model outside the routing table stays a native dsh
  selection.
