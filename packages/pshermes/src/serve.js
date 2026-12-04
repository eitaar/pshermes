// The Local Provider's lifetime: bind the declared loopback, publish the rendezvous file, and hand
// back the close handle. The CLI and the dsh Host start it through this one function, so neither can
// publish a handle for a listener it did not open.
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { dirname } from 'node:path'
import { serve } from '@hono/node-server'
import { publishProviderHost } from './control-file.js'
import { createServer } from './server.js'

/**
 * @param config - the connection configuration this process serves; its `file` locates the
 *   adjacent private directory the owner file is published in.
 * @param siwc - the plan bridge, when any connection authenticates through it.
 * @returns the bound port and a `close` that resolves once the listener is gone.
 */
export async function startLocalProvider({ config, siwc }) {
  const hostKey = randomBytes(32).toString('base64url')
  const server = serve({ fetch: createServer({ config, siwc, hostKey }).fetch, port: config.port ?? 0, hostname: '127.0.0.1' })
  try {
    // `once` rejects when the listener fails instead, so a port already in use never leaves a
    // handle pointing every harness at a dead address.
    await once(server, 'listening')
    const { port } = server.address()
    await publishProviderHost(dirname(config.file), port, hostKey)
    return { port, close: () => new Promise(resolve => server.close(() => resolve())) }
  } catch (error) {
    server.close()
    throw error
  }
}
