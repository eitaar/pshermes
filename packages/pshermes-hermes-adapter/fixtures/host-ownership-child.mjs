import { openHostOwnership } from '../src/host-ownership.js'

const guard = await openHostOwnership({ directory: process.argv[2] })
process.on('message', async ({ id, method, args }) => {
  try {
    if (!['reserve', 'release', 'claimHost', 'assertHost', 'reserveConsumer', 'claimConsumer', 'assertConsumer'].includes(method)) throw new Error('invalid fixture operation')
    process.send({ id, result: await guard[method](...args) })
  } catch (error) { process.send({ id, error: error.code ?? 'fixture/failed' }) }
})
process.send({ ready: true })
