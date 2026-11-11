import { isAbsolute } from 'node:path'
import { authError } from './central-auth-store.js'
import { openHostOwnership } from './host-ownership.js'
import { hasHostOwnership } from './host-lifecycle.js'

/** Explicit audited recovery, never evidence of provider settlement or non-delivery. */
export async function runRequestRecovery(args) {
  const [operation, ...rest] = args
  if (operation !== 'abandon' && operation !== 'retire-owner') throw authError('arguments-invalid')
  let directory, previousBootId, registrationId
  let acknowledged = false
  const requestIds = []
  for (let index = 0; index < rest.length; index++) {
    const argument = rest[index]
    if (argument === (operation === 'abandon' ? '--acknowledge-possible-remote-completion-and-billing' : '--acknowledge-prior-boot-retirement')
      && !acknowledged) acknowledged = true
    else if (argument === '--config-dir' && directory === undefined && rest[index + 1] && !rest[index + 1].startsWith('--')) directory = rest[++index]
    else if (operation === 'abandon' && argument === '--request' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(rest[index + 1] ?? '')) requestIds.push(rest[++index])
    else if (operation === 'retire-owner' && argument === '--previous-boot' && previousBootId === undefined
      && /^[1-9]\d{17,18}$/.test(rest[index + 1] ?? '')) previousBootId = rest[++index]
    else if (operation === 'retire-owner' && argument === '--registration' && registrationId === undefined
      && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(rest[index + 1] ?? '')) registrationId = rest[++index]
    else throw authError('arguments-invalid')
  }
  if (!isAbsolute(directory ?? '') || !acknowledged || (operation === 'abandon'
    ? !requestIds.length || new Set(requestIds).size !== requestIds.length : !previousBootId || !registrationId)) throw authError('arguments-invalid')
  if (!await hasHostOwnership(directory)) throw authError('store-missing')
  const guard = await openHostOwnership({ directory })
  return operation === 'abandon' ? guard.abandonRequests({ requestIds, acknowledgeUnknownOutcome: acknowledged })
    : guard.retireIdleOwner({ previousBootId, registrationId, acknowledgePriorBootRetirement: acknowledged })
}
