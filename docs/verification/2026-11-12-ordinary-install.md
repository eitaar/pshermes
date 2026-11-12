# An ordinary install: three harnesses from the dsh WebUI (2026-11-12)

What this checks: the packed tarballs install into a plain npm-installed dsh, sign in works,
and a real prompt travels each route — dsh, Pi and Hermes — from the WebUI. The Hermes route
runs on a native `key_cmd` provider row: no provider plugin, no second Hermes home.

## Setup

| Thing | Value |
|---|---|
| dsh | `@deepseek-ai/dsh@0.2.2-rc.1`, npm-installed, no launcher, no source checkout |
| Packages | `pshermes-session-0.0.1.tgz`, `pshermes-hermes-adapter-0.0.1.tgz` from `npm pack` |
| Profile | bundles `@deepseek-ai/dsh-base`, `@deepseek-ai/dsh-web-app`, `@pshermes/session`, `@pshermes/hermes-adapter` |
| Home | a scratch `DSH_HOME` and config directory, the machine's own Hermes home |
| Sign-in | `pshermes auth login --config-dir <dir> --consent` |

Preflight (`--check`) passed before the run.

## Result

Each row is one marker message typed into the composer after choosing that model in the model
menu, and the answer that followed.

| Route | Model | Answer arrived | Footer |
|---|---|---|---|
| dsh | `gpt-6.1-sol` | 5.4 s | default model |
| Pi | `gpt-6-luna` | 8.4 s | `Pi RPC · 権限はPi側の設定に従います`, `High` |
| Hermes | `gpt-6-sol` | 15.6 s | `Hermes`, approval `smart` |

A second Hermes turn asked for a shell command and an exact reply: it ran the tool (two steps)
and answered `NATIVE_TOOL_OK`, so the native provider carries streaming and the native tool loop,
not only a plain completion.

## What had to be true

- **Start dsh inside the workspace the seat lives in.** dsh attaches a session only to the
  workspace of the cwd it was created in and refuses one whose cwd moved.
- **The Hermes home must be a provisioned Hermes install** — the user's own home, which it is.
  The earlier design needed a second home and `hermes pm repair`; the native provider row needs
  neither.

## Defects this run found

- The Hermes gateway took its binary from `LOCALAPPDATA` alone and started nothing when the
  packaged path was absent, while `hermes` resolved on PATH.
- A persisted seat session whose working directory moved failed with a message that named
  neither the session nor the fix.
- A served Hermes turn rewrote `config.yaml`, which the projected home then refused; that whole
  class disappears with the native provider.

## Superseded

An earlier pass on this branch ran the same three routes through a provider plugin in a second
Hermes home (`<config>/generated/hermes-chatgpt`). Those numbers were 4.4 s / 4.4 s / 9.5 s. That
design is gone: the token now comes from Hermes' own `key_cmd`, and the plugin, the sentinel URL,
the second home and the provisioning step were deleted.
