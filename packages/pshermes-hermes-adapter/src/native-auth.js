import { join } from 'node:path'
import { authError } from './central-auth-store.js'
import { createCentralAuth } from './central-auth.js'
import { createRequestAuthority } from './central-request.js'
import { openHostOwnership } from './host-ownership.js'

async function open(directory, initialize, requestOwnerPid) {
  const guard = await openHostOwnership({ directory }, requestOwnerPid === undefined ? {} : {
    processId: requestOwnerPid, requestProcessId: process.pid,
  })
  const context = await guard.getRequestContext()
  if (initialize && context.ticket !== null) throw authError('owner-lost')
  if (!initialize && !context.binding) throw authError('login-required')
  const auth = await createCentralAuth({ directory: join(directory, '.pshermes-auth') })
  const status = await auth.status()
  if (status.state !== 'stored') throw authError(status.state === 'signed-out' ? 'login-required' : status.state)
  const binding = { generation: status.generation, registrationId: status.active }
  if (initialize) await guard.bindAuthentication(context.nonce, binding)
  else if (binding.generation !== context.binding.generation || binding.registrationId !== context.binding.registrationId) throw authError('adoption-required')
  return createRequestAuthority({ guard, ...context, binding, auth,
    // If a dispatched outcome cannot be recorded, death of its OS owner fences every peer.
    onSettlementFailure: () => process.exit(1),
  })
}

export const initializeHostAuthentication = directory => open(directory, true)
export const openNativeAuthentication = directory => open(directory, false)
export async function openHermesAuthentication(directory) {
  const requester = await openHostOwnership({ directory })
  const owner = await requester.findConsumerAncestor()
  return open(directory, false, owner.pid)
}
