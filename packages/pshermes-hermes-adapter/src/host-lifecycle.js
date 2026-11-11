import { lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { authError } from './central-auth-store.js'
import { openHostOwnership } from './host-ownership.js'

export const ownershipNonceEnvironment = 'PSHERMES_HOST_OWNERSHIP_NONCE'
export const consumerEnvironment = 'PSHERMES_MANAGED_CONSUMER'
const canonical = directory => process.platform === 'win32' ? resolve(directory).toLowerCase() : resolve(directory)
let managedHost
let managedConsumer

export async function attachManagedHost(directory, nonce) {
  if (managedHost) throw authError('owner-lost')
  const guard = await openHostOwnership({ directory })
  await guard.claimHost(nonce)
  managedHost = { directory: canonical(directory), nonce, guard, launches: new Set(), closing: false }
}

export async function assertManagedHost(directory) {
  if (managedHost) {
    if (typeof directory !== 'string' || canonical(directory) !== managedHost.directory) throw authError('owner-lost')
    await managedHost.guard.assertHost(managedHost.nonce)
  } else if (process.env[ownershipNonceEnvironment] !== undefined || (directory !== undefined && await hasHostOwnership(directory))) {
    throw authError('owner-lost')
  }
}

export async function attachManagedConsumer(binding) {
  if (managedHost || managedConsumer || !binding || Object.keys(binding).sort().join() !== 'directory,nonce,ticket') throw authError('owner-lost')
  const guard = await openHostOwnership({ directory: binding.directory })
  await guard.assertConsumer(binding.nonce, binding.ticket)
  managedConsumer = { ...binding, guard }
}

export async function assertManagedConsumer() {
  if (!managedConsumer) throw authError('owner-lost')
  await managedConsumer.guard.assertConsumer(managedConsumer.nonce, managedConsumer.ticket)
}

function consumerReady(child) {
  return new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer)
      child.off('message', message); child.off('error', failed); child.off('exit', exited)
      if (error) reject(error)
      else resolve()
    }
    const message = value => finish(value?.type === 'pshermes/consumer-ready' && value.pid === child.pid
      && Object.keys(value).sort().join() === 'pid,type' ? undefined : authError('owner-lost'))
    const failed = () => finish(authError('owner-lost'))
    const exited = () => finish(authError('owner-lost'))
    const timer = setTimeout(failed, 30000)
    child.once('message', message); child.once('error', failed); child.once('exit', exited)
  })
}

export async function prepareManagedConsumer() {
  await assertManagedHost(process.env.PSHERMES_MODEL_CONFIG_DIR)
  if (!managedHost) return undefined
  if (managedHost.closing) throw authError('owner-closing')
  let settled
  const launch = { done: new Promise(resolve => { settled = resolve }), stop: undefined, failure: undefined }
  managedHost.launches.add(launch)
  const fail = error => { launch.failure = error; settled() }
  let ticket
  try {
    ticket = await managedHost.guard.reserveConsumer(managedHost.nonce)
    if (managedHost.closing) throw authError('owner-closing')
  } catch (error) { fail(error); throw error }
  const adopt = async (pid, stop, expected) => {
    launch.stop = stop
    try { return await managedHost.guard.adoptConsumer(managedHost.nonce, ticket, pid, expected) }
    catch (error) { launch.failure = error; throw error }
    finally { settled() }
  }
  return {
    environment: { [consumerEnvironment]: JSON.stringify({ directory: managedHost.directory, nonce: managedHost.nonce, ticket }) },
    adopt,
    async adoptNode(child, stop) {
      launch.stop = stop
      try {
        await consumerReady(child)
        await adopt(child.pid, stop)
        await new Promise((resolve, reject) => child.send({ type: 'pshermes/consumer-approved' }, error => error ? reject(error) : resolve()))
      } catch (error) { fail(error); throw error }
    },
    fail,
  }
}

export function installManagedHostLifetime(ctx) {
  if (managedHost) ctx.effect(() => () => shutdownManagedHost(), 'pshermes-host.ownership')
}

export async function shutdownManagedHost() {
  if (!managedHost) return
  if (managedHost.shutdown) return managedHost.shutdown
  managedHost.closing = true
  managedHost.shutdown = (async () => {
    const errors = []
    try { await managedHost.guard.sealHost(managedHost.nonce) } catch (error) { errors.push(error) }
    const outcomes = await Promise.allSettled([...managedHost.launches].map(async launch => {
      await launch.done
      await launch.stop?.()
      if (launch.failure) throw launch.failure
      return undefined
    }))
    errors.push(...outcomes.filter(result => result.status === 'rejected').map(result => result.reason))
    if (errors.length) throw new AggregateError(errors, 'Managed consumer shutdown could not be verified')
    await managedHost.guard.confirmShutdown(managedHost.nonce)
  })()
  return managedHost.shutdown
}

export async function withStoppedOwnership(directory, operation, accountIntent) {
  const guard = await openHostOwnership({ directory })
  const nonce = await guard.reserve('repair', accountIntent)
  let failure
  try { return await operation({ guard, nonce }) }
  catch (error) { failure = error; throw error }
  finally {
    try { await guard.release(nonce) }
    catch (cleanup) {
      if (failure) throw new AggregateError([failure, cleanup], 'Stopped operation and ownership cleanup failed; ownership retained')
      throw cleanup
    }
  }
}

export async function hasHostOwnership(directory) {
  try { await lstat(join(directory, '.pshermes-ownership')); return true }
  catch (error) { if (error.code === 'ENOENT') return false; throw authError('store-invalid') }
}
