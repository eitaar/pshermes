# An ordinary install: three harnesses from the dsh WebUI (2026-11-12)

What this checks: the packed tarballs install into a plain npm-installed dsh, sign in
works, and a real prompt travels each route — dsh, Pi and Hermes — from the WebUI.

## Setup

| Thing | Value |
|---|---|
| dsh | `@deepseek-ai/dsh@0.2.2-rc.1`, npm-installed, no launcher, no source checkout |
| Packages | `pshermes-session-0.0.1.tgz`, `pshermes-hermes-adapter-0.0.1.tgz` from `npm pack` |
| Profile | bundles `@deepseek-ai/dsh-base`, `@deepseek-ai/dsh-web-app`, `@pshermes/session`, `@pshermes/hermes-adapter` |
| Home | a scratch `DSH_HOME`, a scratch config directory, the machine's Pi agent dir and Hermes home |
| Sign-in | `pshermes auth login --config-dir <dir> --consent` |

Preflight (`--check`) passed before the run: *"Model configuration preflight passed for
pi/hermes/dsh; 0 native section(s) will be replaced in managed fields only."*

## Result

Each row is one marker message typed into the composer after choosing that model in the
model menu, and the assistant's answer that followed.

| Route | Model | Answer arrived | Footer |
|---|---|---|---|
| dsh | `gpt-6.1-sol` | 4.4 s | default model |
| Pi | `gpt-6-luna` | 7.4 s | `Pi RPC · 権限はPi側の設定に従います`, `High` |
| Hermes | `gpt-6-sol` | 7.4 s | `Hermes`, approval `smart` |

`GET /api/pshermes/models` returned the same three routes, so the API agreement is not the
interesting part; the point is that each one answered a real prompt in a plain install.

## What had to be true

- **Start dsh inside the workspace the seat lives in.** dsh attaches a session only to the
  workspace of the cwd it was created in and refuses one whose cwd moved.
- **Provision the projected Hermes home once.** `HERMES_HOME=<config>/generated/hermes-chatgpt
  hermes pm repair`; without it `hermes serve` refuses that data root ("no dependency
  environment is committed for this install") and the Hermes route has no backend.

Both are documented in [install](../install.md).

## Defects this run found

- The Hermes gateway took its binary from `LOCALAPPDATA` alone and started nothing when the
  packaged path was absent, while `hermes` resolved on PATH.
- A persisted seat session whose working directory moved failed with a message that named
  neither the session nor the fix.

Both are fixed on this branch; the startup lock's heartbeat and the credential store's
independence from `LastBootUpTime` were found and fixed earlier in the same effort.
