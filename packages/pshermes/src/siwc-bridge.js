import { dirname, join, resolve } from 'node:path'
import { createCentralAuth } from '@pshermes/hermes-adapter/central-auth'

export const siwcBase = 'https://api.openai.com/v1'

export function createSiwcBridge({ file }) {
  const directory = join(dirname(resolve(file)), '.pshermes-auth')
  let opening
  const open = () => opening ??= createCentralAuth({ directory }).catch(error => { opening = undefined; throw error })
  return {
    async authorize({ registrationId, signal } = {}) {
      const auth = await open()
      const binding = await auth.binding()
      if (registrationId !== undefined && registrationId !== binding.registrationId) {
        throw Object.assign(Error('Account changed'), { code: 'auth/account-changed' })
      }
      const credential = await auth.resolve({ expectedGeneration: binding.generation, signal })
      return { registrationId: credential.registrationId, accessToken: credential.accessToken }
    },
    async publicStatus() {
      try { const auth = await open(); return await auth.status() } catch { return { state: 'unavailable' } }
    },
  }
}
