import { authError } from '@pshermes/provider/central-auth-store'

/**
 * Private native boundary: refresh stays central, and what crosses it is one access
 * credential pinned to the generation and registration it was admitted under.
 *
 * No request is recorded. A request whose outcome is unknown is the harness's report to
 * make, not a durable ledger's; pshermes neither resolves nor replays it.
 */
const FIELDS = 'accessToken,epoch,expiresAt,generation,registrationId'

const sameBinding = (credential, expected) => credential.generation === expected.generation
  && credential.registrationId === expected.registrationId

const usable = credential => typeof credential.accessToken === 'string' && credential.accessToken.length > 0
  && !/[\x00-\x20\x7f]/.test(credential.accessToken)
  && Number.isSafeInteger(credential.epoch) && credential.epoch >= 0
  && Number.isSafeInteger(credential.expiresAt)

export function createCredentialAuthority({ binding, auth, now = Date.now, admissionMs = 30000 }) {
  const expected = { ...binding }
  let admitted

  const bounded = signal => (signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000))

  const resolveCredential = async signal => {
    const credential = await auth.resolve({ expectedGeneration: expected.generation, signal })
    if (!credential || Object.keys(credential).sort().join() !== FIELDS
      || !sameBinding(credential, expected) || !usable(credential)) throw authError('token-invalid')
    return credential
  }

  return {
    /** The credential one managed request carries. Nothing is reserved or recorded. */
    async admit({ signal } = {}) {
      const boundedSignal = bounded(signal)
      boundedSignal.throwIfAborted()
      const credential = await resolveCredential(boundedSignal)
      boundedSignal.throwIfAborted()
      if (credential.expiresAt <= now()) throw authError('token-expired')
      return { accessToken: credential.accessToken, epoch: credential.epoch, expiresAt: credential.expiresAt,
        generation: credential.generation, registrationId: credential.registrationId }
    },
    async isConfigured() {
      const status = await auth.status()
      return status.generation === expected.generation && status.active === expected.registrationId && status.state === 'stored'
    },
    /** Admission before a prompt: the credential still belongs to the admitted generation. */
    async preflight({ signal } = {}) {
      const boundedSignal = bounded(signal)
      boundedSignal.throwIfAborted()
      const at = now()
      if (admitted && admitted.expiresAt > at) return admitted.value
      const credential = await resolveCredential(boundedSignal)
      const value = { generation: credential.generation, registrationId: credential.registrationId }
      admitted = { value, expiresAt: Math.min(credential.expiresAt, at + admissionMs) }
      return value
    },
  }
}
