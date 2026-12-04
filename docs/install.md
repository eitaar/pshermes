# Installing pshermes into an existing dsh

pshermes is a dsh plugin. It gives the dsh WebUI three things:

- a model picker that offers dsh, Pi and Hermes models, and starts the harness a model maps to
- one managed ChatGPT sign-in shared by those harnesses
- Pi and Hermes sessions that behave like dsh sessions (questions, skills, runtime commands, change cards, archive)

Nothing else is required: no launcher, no second dsh installation, no ownership store.

## 1. Install the bundle

The repository root is the installable dsh bundle. Install it into the profile you use, naming an
absolute Git address:

```text
dsh plugin --profile <profile> add "git+file:///abs/path/to/pshermes"
```

dsh records the bundle in that profile's `dsh.profile.bundles` and applies its layers in order:
`packages/pshermes-session/dsh-layer.yml` inserts the harness-selector row, then
`packages/pshermes-hermes-adapter/dsh-layer.yml` inserts the adapter row and disables the stock
brand seat, which hosts the harness menu. The session row must exist first; the adapter cannot
start on its own.

The bundle ships `@pshermes/provider`, `@pshermes/session` and `@pshermes/hermes-adapter` as source,
so a Git install builds nothing and runs no prepare step. A local `git+file://` address verifies an
unpublished change, but installs the committed tree: commit first or append `#<commit>`. On Windows
the address needs three slashes, `git+file:///C:/Users/you/src/pshermes`. Once the repository is
public the same command takes its address. Pin `#develop` until the bundle reaches the default
branch; a ref without it installs a placeholder that mounts nothing:

```text
dsh plugin --profile <profile> add github:eitaar/pshermes#develop
```

### Replacing a split install, and upgrading

A profile that still lists `@pshermes/session` or `@pshermes/hermes-adapter` as its own bundles
composes duplicate rows. Remove them once:

```text
dsh plugin --profile <profile> remove @pshermes/session @pshermes/hermes-adapter
```

Re-running `add` at an address that is already installed does not upgrade it. Use `update`:

```text
dsh plugin --profile <profile> update @pshermes/pshermes
```

## 2. Verify the composition

```text
dsh --profile <profile> --dump-config
```

The composed config ends with the `@pshermes/pshermes` layer holding the `pshermes-session` row and
then the `pshermes-hermes-adapter` row. In a `web` profile the same layer also reports the brand
row as patched, so no profile file, bundle list or mounted row needs an edit by hand.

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

### First run: let the dashboard create the store

A fresh profile needs no hand-written `models.yml`. Sign in from the dashboard first, then press
**設定を作成**: the plugin writes `models.yml` with the loopback row, your ChatGPT account as its one
connection, no model rows, and `.env` with one generated inference key. The port it names is the one
the Host then serves. Press **設定を適用** to publish the native files, restart the Host, and pick a
model from the live catalog. `models.yml` remains the place for API-key connections, capability
overrides and different native locations — edit it there and publish again, or add an API-key
connection from the Overview.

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

The plugin also serves the Local Provider itself, on the loopback port `models.yml` declares, so
no second terminal and no `provider.yml` are involved: the connections are the registry's providers
— a `auth: chatgpt` provider becomes the SIWC connection bound to the account you just signed into,
an API-key provider brings its adjacent `.env` value. If the port is already in use the dashboard
says so and the rest of the panel stays usable. Keep an external provider by setting the plugin
row's `localProviderDirectory`; that provider is then left alone.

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
