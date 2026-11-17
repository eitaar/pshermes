import { join } from 'node:path'
import { authError } from './central-auth-store.js'
import { createCentralAuth } from './central-auth.js'
import { createCredentialAuthority } from './central-request.js'

/**
 * The credential boundary for every managed harness. What a caller is admitted under is
 * the account the auth store currently holds; nothing else about who is asking is
 * checked, because pshermes no longer keeps a record of who owned what when.
 */
async function open(directory, { createAuth = createCentralAuth } = {}) {
  const auth = await createAuth({ directory: join(directory, '.pshermes-auth') })
  const bind = async () => {
    const status = await auth.status()
    if (status.state !== 'stored') throw authError(status.state === 'signed-out' ? 'login-required' : status.state)
    return createCredentialAuthority({ binding: { generation: status.generation, registrationId: status.active }, auth })
  }
  let authority = await bind()
  const resolve = async (method, options) => {
    try { return await authority[method](options) }
    catch (error) {
      if (error?.code !== 'auth/adoption-required') throw error
      const replacement = await bind()
      authority = replacement
      // Only the next resolution adopts the new account; issued credentials stay untouched.
      return replacement[method](options)
    }
  }
  return {
    admit: options => resolve('admit', options),
    preflight: options => resolve('preflight', options),
    isConfigured: () => authority.isConfigured(),
  }
}

export const initializeHostAuthentication = (directory, deps) => open(directory, deps)
export const openNativeAuthentication = directory => open(directory)
export const openHermesAuthentication = directory => open(directory)
