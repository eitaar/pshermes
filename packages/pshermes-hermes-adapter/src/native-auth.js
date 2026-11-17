import { join } from 'node:path'
import { authError } from './central-auth-store.js'
import { createCentralAuth } from './central-auth.js'
import { createCredentialAuthority } from './central-request.js'

export function verifyAccountIdentity(current, expected) {
  if (expected && (current.clientId !== expected.clientId || current.subject !== expected.subject)) {
    throw authError('account-changed')
  }
}

/** Native authorities may adopt a new generation only under their original verified identity. */
async function open(directory, { createAuth = createCentralAuth, expectedIdentity } = {}) {
  const auth = await createAuth({ directory: join(directory, '.pshermes-auth') })
  const admitted = Object.freeze(await auth.binding())
  verifyAccountIdentity(admitted, expectedIdentity)
  const accountIdentity = Object.freeze({ clientId: admitted.clientId, subject: admitted.subject })
  const bind = ({ generation, registrationId }) => createCredentialAuthority({ binding: { generation, registrationId }, auth })
  let authority = bind(admitted)
  const resolve = async (method, options) => {
    try { return await authority[method](options) }
    catch (error) {
      if (error?.code !== 'auth/adoption-required') throw error
      const current = await auth.binding()
      verifyAccountIdentity(current, admitted)
      const replacement = bind(current)
      authority = replacement
      // Issued credentials stay untouched; this retry can only adopt the same identity.
      return replacement[method](options)
    }
  }
  return {
    accountIdentity,
    binding: () => auth.binding(),
    admit: options => resolve('admit', options),
    preflight: options => resolve('preflight', options),
    isConfigured: () => authority.isConfigured(),
  }
}

export const initializeHostAuthentication = (directory, deps) => open(directory, deps)
export const openNativeAuthentication = (directory, expectedIdentity) => open(directory, { expectedIdentity })
export const openHermesAuthentication = directory => open(directory)
