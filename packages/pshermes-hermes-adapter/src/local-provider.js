import { join } from 'node:path'
import { loadAddedConnections } from '@pshermes/provider/saved-connections'
import { startLocalProvider } from '@pshermes/provider/serve'
import { createSiwcBridge } from '@pshermes/provider/siwc-bridge'

// The sidecar prefix the dashboard's add-provider route publishes beside. No file of this name is
// read: the connections come from the registry, so the owner has no second configuration to write.
const providerFile = 'provider.yml'

/**
 * Serve the loopback this Host's registry declares.
 *
 * A fresh install has no second terminal: the connections are the registry's own providers, their
 * keys come from its adjacent `.env`, and the ChatGPT plan is reached through the same central store
 * the dashboard signs into.
 *
 * @param plan - the prepared configuration, absent while there is nothing published to serve.
 * @param external - the provider directory the owner declared, when that provider is not this Host's.
 * @returns `listening`, `failed` with a reason the dashboard names, or undefined when this Host
 *   serves no loopback. A dead loopback is reported rather than thrown: the dashboard is the surface
 *   that has to stay reachable to repair it.
 */
export async function installLocalProvider(ctx, { plan, external }) {
  if (external !== undefined || plan?.localDsh === undefined) return undefined
  const { directory, connections, inferenceKey, port } = plan.localDsh
  const config = { file: join(directory, providerFile), inferenceKey, connections, port }
  // A connection added from the dashboard lives in a sidecar beside that name, so a restart must
  // keep serving it instead of silently dropping every API-key offering.
  try {
    await loadAddedConnections(config.file, connections, inferenceKey)
  } catch {
    return { state: 'failed', reason: 'connections-invalid' }
  }
  const siwc = Object.values(connections).some(connection => connection.auth === 'siwc') ? createSiwcBridge(config) : undefined
  try {
    const { close } = await startLocalProvider({ config, siwc })
    ctx.effect(() => () => close(), 'pshermes-provider.host')
    return { state: 'listening' }
  } catch (error) {
    return { state: 'failed', reason: error?.code === 'EADDRINUSE' ? 'port-in-use' : 'unavailable' }
  }
}
