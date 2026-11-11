import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { openAuthStore, readAuthSnapshot, authError } from './central-auth-store.js'

const directScope = 'chatgpt.tokens.use.direct'
const string = value => typeof value === 'string' && value.length > 0 && value.length < 65536
const budget = (signal, ms) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)
// The Windows query spawns PowerShell (~500 ms). A boot id cannot change under a
// running process, so resolve it once per process.
let bootIdInFlight
export function systemBootId() {
  bootIdInFlight ??= readSystemBootId().catch(error => { bootIdInFlight = undefined; throw error })
  return bootIdInFlight
}
async function readSystemBootId() {
  if (process.platform === 'linux') return (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
  if (process.platform === 'win32') {
    const { stdout } = await promisify(execFile)(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks"], { timeout: 5000, windowsHide: true })
    if (!/^\d+$/.test(stdout.trim())) throw authError('boot-unavailable')
    return stdout.trim()
  }
  throw authError('boot-unavailable')
}
function tokenSet(value) {
  if (!value || !string(value.accessToken) || !string(value.idToken)
    || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= 0 || !Array.isArray(value.scopes)
    || value.scopes.some(scope => !string(scope)) || (!string(value.refreshToken) && !(value.refreshToken === null && !value.scopes.includes(directScope))) || (value.earliestRefreshAt !== null && !Number.isSafeInteger(value.earliestRefreshAt))) throw authError('token-invalid')
  return { accessToken: value.accessToken, refreshToken: value.refreshToken, idToken: value.idToken,
    expiresAt: value.expiresAt, scopes: [...value.scopes], earliestRefreshAt: value.earliestRefreshAt }
}
function validate(state) {
  for (const [id, record] of Object.entries(state.registrations)) {
    if (record.id !== id || !string(record.label) || !string(record.clientId) || record.clientId === 'dynamic_agent_client'
      || record.issuer !== 'https://auth.openai.com' || (!string(record.subject) && !(record.pending === true && record.subject === null && record.tokens === null)) || typeof record.email !== 'string'
      || !Number.isSafeInteger(record.epoch) || record.epoch < 0 || !Number.isSafeInteger(record.savedAt) || !string(record.bootId)
      || (record.remoteRevocation !== undefined && !['confirmed', 'unconfirmed', 'not-applicable'].includes(record.remoteRevocation))
      || (record.attempt !== null && (!record.attempt || !['refresh', 'logout'].includes(record.attempt.kind) || !string(record.attempt.id)))) throw authError('store-invalid')
    if (record.tokens !== null) tokenSet(record.tokens)
  }
  return state
}
const checkGeneration = (state, generation) => { if (generation !== state.generation) throw authError('adoption-required') }

function statusOf(state, boot) {
  validate(state)
  const active = state.active && state.registrations[state.active]
  return { generation: state.generation, active: state.active,
    state: !active?.tokens ? 'signed-out' : active.attempt || active.bootId !== boot ? 'reauth-required'
      : !active.tokens.scopes.includes(directScope) ? 'plan-disabled' : 'stored',
    registrations: Object.values(state.registrations).map(record => ({ id: record.id, label: record.label, email: record.email, pending: record.pending === true,
      connected: record.tokens !== null, expiresAt: record.tokens?.expiresAt ?? null, remoteRevocation: record.remoteRevocation ?? null })) }
}

export async function inspectAbandonmentAuthentication(directory) {
  const boot = await systemBootId()
  const state = await readAuthSnapshot(directory)
  const status = statusOf(state, boot)
  const active = state.registrations[state.active]
  if (active?.attempt) throw authError('reauth-required')
  if (active && Date.now() < active.savedAt) throw authError('clock-invalid')
  return { ...status, bootId: active?.bootId }
}

export async function inspectCentralAuthentication(directory) {
  const { bootId: _boot, ...status } = await inspectAbandonmentAuthentication(directory)
  if (status.state !== 'stored') throw authError(status.state === 'signed-out' ? 'login-required' : status.state)
  return status
}

/** Only verified login advances a saved registration's boot; refresh and logout preserve it. */
export async function hasReturningAuthentication(directory, registrationId, minimumBootId) {
  const state = validate(await readAuthSnapshot(directory))
  const record = state.registrations[registrationId]
  return !!record && record.pending !== true && /^\d+$/.test(record.bootId)
    && BigInt(record.bootId) >= BigInt(minimumBootId)
}

/** Recovery admission only; the caller must hold ownership exclusion through reservation. */
export async function assertPendingReturningAuthentication(directory, binding, retirementBootId) {
  const state = validate(await readAuthSnapshot(directory))
  if (state.generation !== binding.generation || state.active !== binding.registrationId) throw authError('adoption-required')
  const record = state.registrations[binding.registrationId]
  if (Object.values(state.registrations).some(value => value.pending === true || value.attempt)
    || !record?.tokens || !string(record.subject) || !/^\d+$/.test(record.bootId)
    || BigInt(record.bootId) >= BigInt(retirementBootId)) throw authError('reauth-required')
  if (Date.now() < record.savedAt) throw authError('clock-invalid')
}

/** Central-only Module. Callers must establish Host admission/exclusion before wiring it into a live application. */
export async function createCentralAuth({ directory, provider, now = Date.now, bootId = systemBootId }) {
  const store = await openAuthStore(directory)
  const boot = await bootId().catch(() => { throw authError('boot-unavailable') })
  if (!string(boot)) throw authError('boot-unavailable')
  provider ??= (await import('./siwc-auth-provider.js')).createSiwcProvider()
  const publicStatus = state => statusOf(state, boot)
  async function safe(fn) {
    try { return await fn() } catch (error) { throw error?.code?.startsWith('auth/') ? error : authError('operation-failed') }
  }
  return {
    status: () => safe(async () => publicStatus(await store.read())),
    login: ({ registrationId, expectedGeneration, onAuthorization, signal } = {}) => safe(async () => {
      signal = budget(signal, 600000)
      return store.withLogin(async fence => {
        const before = validate(await store.read({ signal }))
        checkGeneration(before, expectedGeneration)
        const selected = registrationId === undefined ? undefined : before.registrations[registrationId]
        if (registrationId !== undefined && !selected) throw authError('registration-missing')
        const id = selected?.id ?? randomUUID()
        const onRegistration = async clientId => {
          if (!/^[a-zA-Z0-9_-]{1,200}$/.test(clientId) || clientId === 'dynamic_agent_client') throw authError('identity-mismatch')
          if (selected) {
            if (selected.clientId !== clientId) throw authError('identity-mismatch')
            return
          }
          await store.transaction(async tx => {
            validate(tx.state)
            checkGeneration(tx.state, expectedGeneration)
            await fence()
            if (Object.values(tx.state.registrations).some(record => record.clientId === clientId)) throw authError('registration-conflict')
            await tx.commit({ ...tx.state, registrations: { ...tx.state.registrations, [id]: {
              id, label: `ChatGPT ${Object.keys(tx.state.registrations).length + 1}`, clientId,
              issuer: 'https://auth.openai.com', subject: null, email: '', pending: true,
              tokens: null, epoch: 0, savedAt: now(), bootId: boot, attempt: null,
            } } })
          }, { signal })
        }
        const result = await provider.login({ registration: selected && structuredClone(selected), hostId: before.hostId, onAuthorization, onRegistration, signal })
        signal.throwIfAborted()
        if (!result || !string(result.clientId) || result.clientId === 'dynamic_agent_client' || result.issuer !== 'https://auth.openai.com'
          || !string(result.subject) || (selected && (result.clientId !== selected.clientId || (selected.subject !== null && result.subject !== selected.subject)))) throw authError('identity-mismatch')
        const tokens = tokenSet(result.tokens)
        return store.transaction(async tx => {
          validate(tx.state)
          checkGeneration(tx.state, expectedGeneration)
          await fence()
          const duplicate = Object.values(tx.state.registrations).find(record => record.clientId === result.clientId)
          if (duplicate && duplicate.id !== id) throw authError('registration-conflict')
          const pending = tx.state.registrations[id]
          if (pending && pending.clientId !== result.clientId) throw authError('identity-mismatch')
          const next = { ...tx.state, generation: randomUUID(), active: id, registrations: { ...tx.state.registrations,
            [id]: { id, label: pending?.label ?? `ChatGPT ${Object.keys(tx.state.registrations).length + 1}`, pending: false,
              clientId: result.clientId, issuer: result.issuer, subject: result.subject,
              email: typeof result.email === 'string' ? result.email.slice(0, 254) : '',
              tokens, epoch: 0, savedAt: now(), bootId: boot, attempt: null } } }
          await tx.commit(next)
          return publicStatus(next)
        }, { signal })
      }, { signal })
    }),
    logout: ({ registrationId, expectedGeneration, signal } = {}) => safe(async () => {
      signal = budget(signal, 12000)
      return store.transaction(async tx => {
        signal.throwIfAborted()
        validate(tx.state)
        checkGeneration(tx.state, expectedGeneration)
        const id = registrationId ?? tx.state.active
        const record = tx.state.registrations[id]
        if (!record) throw authError('registration-missing')
        let remoteRevocation = record.tokens?.refreshToken ? 'unconfirmed' : record.remoteRevocation ?? 'not-applicable'
        let next = { ...tx.state, generation: randomUUID(), active: tx.state.active === id ? null : tx.state.active,
          registrations: { ...tx.state.registrations, [id]: { ...record, tokens: null, attempt: null, remoteRevocation } } }
        // Keep the revocation credential only in memory so a timeout cannot prevent local removal.
        await tx.commit(next)
        if (record.tokens?.refreshToken) {
          try {
            if (await provider.revoke(structuredClone(record), budget(signal, 4000)) === true) {
              remoteRevocation = 'confirmed'
              next = { ...tx.state, registrations: { ...tx.state.registrations,
                [id]: { ...tx.state.registrations[id], remoteRevocation } } }
              await tx.commit(next)
            }
          } catch { remoteRevocation = 'unconfirmed' }
        }
        return { ...publicStatus(tx.state), remoteRevocation }
      }, { signal: AbortSignal.timeout(12000) })
    }),
    resolve: ({ expectedGeneration, minimumValidityMs = 300000, signal } = {}) => safe(async () => {
      if (!Number.isSafeInteger(minimumValidityMs) || minimumValidityMs < 0 || minimumValidityMs > 3600000) throw authError('arguments-invalid')
      signal = budget(signal, 12000)
      return store.transaction(async tx => {
        validate(tx.state)
        checkGeneration(tx.state, expectedGeneration)
        let record = tx.state.registrations[tx.state.active]
        if (!record?.tokens) throw authError('login-required')
        if (record.attempt || record.bootId !== boot) throw authError('reauth-required')
        if (!Number.isSafeInteger(now()) || now() < record.savedAt) throw authError('clock-invalid')
        if (!record.tokens.scopes.includes(directScope)) throw authError('plan-disabled')
        if (record.tokens.expiresAt - now() <= minimumValidityMs) {
          if (record.tokens.earliestRefreshAt !== null && now() < record.tokens.earliestRefreshAt) throw authError('refresh-too-early')
          const pending = { ...record, attempt: { kind: 'refresh', id: randomUUID() } }
          await tx.commit({ ...tx.state, registrations: { ...tx.state.registrations, [record.id]: pending } })
          try {
            const replacement = tokenSet(await provider.refresh(structuredClone(record), signal))
            signal.throwIfAborted()
            if (replacement.expiresAt - now() <= minimumValidityMs || !replacement.scopes.includes(directScope)) throw authError('token-invalid')
            record = { ...record, tokens: replacement, epoch: record.epoch + 1, savedAt: now(), attempt: null }
            await tx.commit({ ...tx.state, registrations: { ...tx.state.registrations, [record.id]: record } })
          } catch { throw authError('refresh-uncertain') }
        }
        signal.throwIfAborted()
        return { registrationId: record.id, generation: tx.state.generation, epoch: record.epoch,
          accessToken: record.tokens.accessToken, expiresAt: record.tokens.expiresAt }
      }, { signal })
    }),
  }
}
