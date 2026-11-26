#!/usr/bin/env node
// CLI: `pshermes-provider <config.yaml>` — manual start, foreground, Ctrl-C to stop.
import { serve } from '@hono/node-server'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { publishProviderHost } from '@pshermes/hermes-adapter/provider-host'
import { loadConfig } from './config.js'
import { createServer } from './server.js'
import { createSiwcBridge } from './siwc-bridge.js'

const [file] = process.argv.slice(2)
if (!file) {
  console.error('usage: pshermes-provider <config.yaml>')
  process.exit(2)
}

const config = await loadConfig(resolve(file))
const siwc = Object.values(config.connections).some(c => c.auth === 'siwc') ? createSiwcBridge(config) : undefined
const hostKey = randomBytes(32).toString('base64url')
const app = createServer({ config, siwc, hostKey })

// The native provider rows name this port, so an install that declares one binds it. A bare
// `pshermes-provider` launch still takes an ephemeral port, which no native row can follow.
const server = serve({ fetch: app.fetch, port: config.port ?? 0, hostname: '127.0.0.1' })
await once(server, 'listening')
const { port } = server.address()
try {
  await publishProviderHost(dirname(config.file), port, hostKey)
  console.log(`pshermes provider listening on http://127.0.0.1:${port}/v1`)
} catch (error) {
  server.close()
  throw error
}
