#!/usr/bin/env node
// CLI: `pshermes-provider <config.yaml>` — manual start, foreground, Ctrl-C to stop.
import { resolve } from 'node:path'
import { loadConfig } from './config.js'
import { startLocalProvider } from './serve.js'
import { createSiwcBridge } from './siwc-bridge.js'

const [file] = process.argv.slice(2)
if (!file) {
  console.error('usage: pshermes-provider <config.yaml>')
  process.exit(2)
}

const config = await loadConfig(resolve(file))
const siwc = Object.values(config.connections).some(c => c.auth === 'siwc') ? createSiwcBridge(config) : undefined
// The native provider rows name this port, so an install that declares one binds it. A bare
// `pshermes-provider` launch still takes an ephemeral port, which no native row can follow.
const { port } = await startLocalProvider({ config, siwc })
console.log(`pshermes provider listening on http://127.0.0.1:${port}/v1`)
