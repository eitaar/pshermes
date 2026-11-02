import { lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { authError } from './central-auth-store.js'
import { openHostOwnership } from './host-ownership.js'

export const ownershipNonceEnvironment = 'PSHERMES_HOST_OWNERSHIP_NONCE'
const canonical = directory => process.platform === 'win32' ? resolve(directory).toLowerCase() : resolve(directory)
let managedHost

export async function attachManagedHost(directory, nonce) {
  if (managedHost) throw authError('owner-lost')
  const guard = await openHostOwnership({ directory })
  await guard.claimHost(nonce)
  managedHost = { directory: canonical(directory), nonce, guard }
}

export async function assertManagedHost(directory) {
  if (managedHost) {
    if (typeof directory !== 'string' || canonical(directory) !== managedHost.directory) throw authError('owner-lost')
    await managedHost.guard.assertHost(managedHost.nonce)
  } else if (process.env[ownershipNonceEnvironment] !== undefined || (directory !== undefined && await hasHostOwnership(directory))) {
    throw authError('owner-lost')
  }
}

export async function withStoppedOwnership(directory, operation) {
  const guard = await openHostOwnership({ directory })
  const nonce = await guard.reserve('repair')
  let failure
  try { return await operation() }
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
