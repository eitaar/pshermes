import { authError } from './central-auth-store.js'

/** Private native boundary: refresh stays central; receipts contain access credentials only. */
export function createRequestAuthority({ guard, nonce, ticket, binding, auth, now = Date.now, onSettlementFailure }) {
  const expected = { ...binding }
  let poisoned = false
  const settle = async (method, requestId) => {
    try { await guard[method](nonce, ticket, requestId) }
    catch (error) {
      poisoned = true
      onSettlementFailure?.()
      throw error
    }
  }
  const authority = {
    async begin({ signal } = {}) {
      if (poisoned) throw authError('request-uncertain')
      signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000)
      signal.throwIfAborted()
      const requestId = await guard.beginRequest(nonce, ticket, expected)
      try {
        signal.throwIfAborted()
        const credential = await auth.resolve({ expectedGeneration: expected.generation, signal })
        if (!credential || Object.keys(credential).sort().join() !== 'accessToken,epoch,expiresAt,generation,registrationId'
          || credential.generation !== expected.generation || credential.registrationId !== expected.registrationId
          || typeof credential.accessToken !== 'string' || !credential.accessToken || /[\x00-\x20\x7f]/.test(credential.accessToken)
          || !Number.isSafeInteger(credential.epoch) || credential.epoch < 0 || !Number.isSafeInteger(credential.expiresAt)) throw authError('token-invalid')
        await guard.markRequestDispatched(nonce, ticket, requestId)
        signal.throwIfAborted()
        if (credential.expiresAt <= now()) throw authError('token-expired')
        return { requestId, accessToken: credential.accessToken, epoch: credential.epoch, expiresAt: credential.expiresAt,
          generation: credential.generation, registrationId: credential.registrationId }
      } catch (error) {
        // No receipt escaped, so no native provider request could have used this reservation.
        try { await guard.finishRequest(nonce, ticket, requestId) }
        catch (cleanup) { throw new AggregateError([error, cleanup], 'Authentication admission and reservation cleanup failed') }
        throw error
      }
    },
    async isConfigured() {
      if (poisoned) return false
      const status = await auth.status()
      return status.generation === expected.generation && status.active === expected.registrationId && status.state === 'stored'
    },
    async preflight({ signal } = {}) {
      // Preflight proves the authority can admit a request; it never dispatches one, so it
      // must not take the three durable receipt writes an actual request needs.
      signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000)
      signal.throwIfAborted()
      const credential = await auth.resolve({ expectedGeneration: expected.generation, signal })
      if (!credential || credential.generation !== expected.generation || credential.registrationId !== expected.registrationId
        || typeof credential.accessToken !== 'string' || !credential.accessToken) throw authError('token-invalid')
      const binding = await guard.assertAdmission(nonce, ticket, expected)
      return { generation: binding.generation, registrationId: binding.registrationId }
    },
    finish: requestId => settle('finishRequest', requestId),
    uncertain: requestId => settle('markRequestUncertain', requestId),
  }
  return authority
}
