import { join } from 'node:path'
import { authError } from './central-auth-store.js'
import { createCentralAuth } from './central-auth.js'
import { createCredentialAuthority } from './central-request.js'

/**
 * The credential boundary for every managed harness. What a caller is admitted under is
 * the account the auth store currently holds; nothing else about who is asking is
 * checked, because pshermes no longer keeps a record of who owned what when.
 */
async function open(directory) {
  const auth = await createCentralAuth({ directory: join(directory, '.pshermes-auth') })
  const status = await auth.status()
  if (status.state !== 'stored') throw authError(status.state === 'signed-out' ? 'login-required' : status.state)
  return createCredentialAuthority({ binding: { generation: status.generation, registrationId: status.active }, auth })
}

export const initializeHostAuthentication = directory => open(directory)
export const openNativeAuthentication = directory => open(directory)
export const openHermesAuthentication = directory => open(directory)
