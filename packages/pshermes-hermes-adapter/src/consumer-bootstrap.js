import { attachManagedConsumer, consumerEnvironment } from './host-lifecycle.js'

const encoded = process.env[consumerEnvironment]
delete process.env[consumerEnvironment]
try {
  if (!encoded || typeof process.send !== 'function' || !process.connected) throw new Error('missing consumer bootstrap')
  const binding = JSON.parse(encoded)
  await new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer)
      process.off('message', message); process.off('disconnect', disconnected)
      if (error) reject(error)
      else resolve()
    }
    const message = value => finish(value?.type === 'pshermes/consumer-approved' && Object.keys(value).length === 1
      ? undefined : new Error('invalid consumer approval'))
    const disconnected = () => finish(new Error('Host disconnected'))
    const timer = setTimeout(() => finish(new Error('consumer approval timed out')), 30000)
    process.once('message', message); process.once('disconnect', disconnected)
    process.send({ type: 'pshermes/consumer-ready', pid: process.pid }, error => { if (error) finish(error) })
  })
  await attachManagedConsumer(binding)
  process.channel?.unref()
} catch {
  throw new Error('Managed consumer ownership failed; native entry refused')
}
