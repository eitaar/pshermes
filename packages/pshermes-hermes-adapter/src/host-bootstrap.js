import { attachManagedHost, ownershipNonceEnvironment } from './host-lifecycle.js'

// Preload runs before the native entry; do not expose bootstrap authority to native descendants.
const nonce = process.env[ownershipNonceEnvironment]
delete process.env[ownershipNonceEnvironment]
try {
  if (typeof process.send !== 'function' || !process.connected || !nonce) throw new Error('missing bootstrap')
  await attachManagedHost(process.env.PSHERMES_MODEL_CONFIG_DIR, nonce)
  await new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer)
      process.off('message', message)
      process.off('disconnect', disconnected)
      error ? reject(error) : resolve()
    }
    const message = value => finish(value?.type === 'pshermes/host-approved' && Object.keys(value).length === 1
      ? undefined : new Error('invalid approval'))
    const disconnected = () => finish(new Error('launcher disconnected'))
    const timer = setTimeout(() => finish(new Error('approval timed out')), 30000)
    process.on('message', message)
    process.once('disconnect', disconnected)
    process.send({ type: 'pshermes/host-claimed', pid: process.pid }, error => { if (error) finish(error) })
  })
  process.channel?.unref()
} catch {
  throw new Error('Managed Host ownership handshake failed; native entry refused')
}
