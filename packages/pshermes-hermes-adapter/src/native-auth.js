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
  return boundAuthority(auth, admitted)
}

function boundAuthority(auth, admitted) {
  const accountIdentity = Object.freeze({ clientId: admitted.clientId, subject: admitted.subject })
  const bind = ({ generation, registrationId }) => createCredentialAuthority({ binding: { generation, registrationId }, auth })
  let authority = bind(admitted)
  const resolve = async (method, options) => {
    try { return await authority[method](options) }
    catch (error) {
      if (error?.code !== 'auth/adoption-required') throw error
      const current = await auth.binding()
      verifyAccountIdentity(current, accountIdentity)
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

/**
 * A Host mounted before any account exists holds no credential: only a binding a login just
 * stored can mint one, so a signed-out store admits nothing through this object.
 */
function unboundAdmissions(auth) {
  let binding, authority
  return {
    binding: auth.binding,
    bindingInitiallyMissing: true,
    // Nothing is bound yet, so there is no verified generation to be configured for.
    isConfigured: async () => false,
    // The right to mint the first authority is the store's, not the argument's: a binding captured
    // before a logout is refused because the live store no longer holds that generation.
    async forBinding(current) {
      // A real binding always names a generation and a registration; anything else is not one.
      if (!current?.generation || !current.registrationId) throw authError('login-required')
      if (!authority || current.generation !== binding.generation || current.registrationId !== binding.registrationId) {
        // A signed-out store throws login-required here, which is the answer for this call too.
        const stored = await auth.binding()
        if (current.generation !== stored.generation || current.registrationId !== stored.registrationId) throw authError('login-required')
        // The argument only names the binding; the identity the authority carries comes from the store.
        verifyAccountIdentity(current, stored)
        binding = stored
        authority = boundAuthority(auth, stored)
      }
      verifyAccountIdentity(current, authority.accountIdentity)
      return authority
    },
  }
}

// A Host serves multiple conversations. Cache preflight only within the verified generation;
// never change an issued authority's admitted identity to serve another conversation.
// `required: false` is for a Host that mounts its dashboard before any account exists.
export async function openHostAdmissions(directory, { createAuth = createCentralAuth, required = true } = {}) {
  const auth = await createAuth({ directory: join(directory, '.pshermes-auth') })
  let binding
  try { binding = await auth.binding() } catch (error) {
    // A fresh or signed-out store has nothing to bind; only a dashboard-first mount continues.
    if (required || error?.code !== 'auth/login-required') throw error
    return unboundAdmissions(auth)
  }
  let authority = boundAuthority(auth, binding)
  return {
    binding: auth.binding,
    isConfigured: async () => (await auth.status()).state === 'stored',
    forBinding(current) {
      if (current.generation !== binding.generation || current.registrationId !== binding.registrationId) {
        binding = current
        authority = boundAuthority(auth, current)
      }
      verifyAccountIdentity(current, authority.accountIdentity)
      return authority
    },
  }
}

export async function conversationAdmission(source, expectedIdentity) {
  const binding = await source.binding()
  verifyAccountIdentity(binding, expectedIdentity)
  const { clientId, subject } = binding
  return { accountIdentity: { clientId, subject }, authority: await (source.forBinding?.(binding) ?? source) }
}

export const initializeHostAuthentication = (directory, deps) => open(directory, deps)
export const openNativeAuthentication = (directory, expectedIdentity) => open(directory, { expectedIdentity })
export const openHermesAuthentication = directory => open(directory)
