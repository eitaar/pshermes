import { setTimeout as delay } from 'node:timers/promises'
import fs from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { authError, openProtectedStore } from './central-auth-store.js'
import { inspectAbandonmentAuthentication, hasReturningAuthentication, assertPendingReturningAuthentication } from './central-auth.js'
import { inspectSystemProcess, inspectSystemProcesses, inspectSystemDescendant } from './process-identity.js'

const canonical = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
const text = value => typeof value === 'string' && value.length > 0 && value.length < 1024
const identity = value => value && Object.keys(value).sort().join() === 'bootId,pid,started'
  && Number.isSafeInteger(value.pid) && value.pid > 0 && text(value.started) && text(value.bootId)
const authBinding = value => value && Object.keys(value).sort().join() === 'generation,registrationId'
  && text(value.generation) && text(value.registrationId)
const sameAuth = (left, right) => authBinding(left) && authBinding(right)
  && left.generation === right.generation && left.registrationId === right.registrationId
const same = (left, right) => identity(left) && identity(right)
  && left.pid === right.pid && left.started === right.started && left.bootId === right.bootId

const ownerProcesses = owner => [owner.launcher, owner.host, ...owner.consumers.map(consumer => consumer.process),
  ...owner.requests.flatMap(request => [request.process, request.executor])].filter(Boolean)
const windowsTicks = value => typeof value === 'string' && /^[1-9]\d{17,18}$/.test(value)
  && BigInt(value) <= 3155378975999999999n
function priorWindowsOwner(bootId, operator, owner) {
  if (process.platform !== 'win32' || !windowsTicks(bootId) || !windowsTicks(operator.bootId)
    || !windowsTicks(operator.started) || BigInt(bootId) >= BigInt(operator.bootId)
    || BigInt(operator.started) < BigInt(operator.bootId)) return false
  return ownerProcesses(owner).every(process => process.bootId === bootId && windowsTicks(process.started)
    && BigInt(process.started) >= BigInt(bootId) && BigInt(process.started) < BigInt(operator.bootId))
}

/** Private lifecycle boundary, not a request-dispatch authorization or a legacy absence detector. */
export async function openHostOwnership({ directory }, { inspectProcess = inspectSystemProcess, processId = process.pid,
  requestProcessId = processId, inspectDescendant = inspectSystemDescendant, inspectAuthentication = inspectAbandonmentAuthentication } = {}) {
  if (!isAbsolute(directory) || canonical(await fs.realpath(directory)) !== canonical(directory)) throw authError('unsafe-path')
  const installation = canonical(directory)
  const snapshots = new AsyncLocalStorage()
  async function inspect(pid) {
    try {
      const snapshot = snapshots.getStore()
      // Probe mode answers absence with one syscall instead of a process snapshot; callers
      // that only need "has this exact process exited" pay nothing when it already has.
      if (snapshot?.probe) {
        if (pid === self.pid) return self
        try { process.kill(pid, 0) } catch (error) { if (error.code === 'ESRCH') return null }
        const live = await inspectProcess(pid)
        if (live !== null && (!identity(live) || live.pid !== pid)) throw authError('owner-unknown')
        return live
      }
      const value = snapshot?.has(pid) ? snapshot.get(pid) : await inspectProcess(pid)
      if (value !== null && (!identity(value) || value.pid !== pid)) throw authError('owner-unknown')
      return value
    } catch { throw authError('owner-unknown') }
  }
  const self = await inspect(processId)
  if (!self) throw authError('owner-unknown')
  const executor = requestProcessId === processId ? self : await inspect(requestProcessId)
  if (!executor || (!same(executor, self) && !same(await inspectDescendant(requestProcessId, self), executor))) throw authError('owner-lost')
  function validate(state) {
    if (!state || !['bootId,commissioned,installation,owner,version', 'abandonments,bootId,commissioned,installation,owner,version'].includes(Object.keys(state).sort().join())
      || state.version !== 1 || state.installation !== installation || !text(state.bootId)
      || typeof state.commissioned !== 'boolean' || (!state.commissioned && state.owner !== null)
      || (state.owner !== null && (Object.keys(state.owner).sort().join() !== 'authentication,closing,consumers,drained,host,launcher,mode,nonce,requests'
        || !text(state.owner.nonce) || !identity(state.owner.launcher) || state.owner.launcher.bootId !== state.bootId
        || !['startup', 'repair'].includes(state.owner.mode) || typeof state.owner.closing !== 'boolean'
        || typeof state.owner.drained !== 'boolean' || (state.owner.drained && !state.owner.closing)
        || (state.owner.host !== null && (!identity(state.owner.host) || state.owner.host.bootId !== state.bootId))
        || (state.owner.authentication !== null && !authBinding(state.owner.authentication))
        || !Array.isArray(state.owner.requests)
        || state.owner.requests.some(request => !request || Object.keys(request).sort().join() !== (request.executor ? 'executor,id,phase,process,ticket' : 'id,phase,process,ticket')
          || (request.executor !== undefined && (!identity(request.executor) || request.executor.bootId !== state.bootId))
          || !text(request.id) || !['reserved', 'dispatched', 'uncertain'].includes(request.phase) || !identity(request.process)
          || request.process.bootId !== state.bootId || !(request.ticket === null || text(request.ticket)))
        || new Set(state.owner.requests.map(request => request.id)).size !== state.owner.requests.length
        || (state.owner.requests.length && (!state.owner.authentication || state.owner.drained))
        || (state.owner.host === null && state.owner.authentication !== null)
        || !Array.isArray(state.owner.consumers)
        || state.owner.consumers.some(item => !item || Object.keys(item).sort().join() !== 'process,ticket' || !text(item.ticket)
          || (item.process !== null && (!identity(item.process) || item.process.bootId !== state.bootId)))
        || (state.owner.host === null && (state.owner.consumers.length !== 0 || state.owner.closing || state.owner.drained))
        || new Set(state.owner.consumers.map(item => item.ticket)).size !== state.owner.consumers.length
        || state.owner.requests.some(request => !same(request.process, request.ticket === null ? state.owner.host
          : state.owner.consumers.find(consumer => consumer.ticket === request.ticket)?.process))
        || (state.owner.mode === 'repair' && (state.owner.host !== null || state.owner.consumers.length))))) throw authError('store-invalid')
    if (state.abandonments !== undefined) {
      if (!Array.isArray(state.abandonments) || new Set(state.abandonments.map(item => item?.id)).size !== state.abandonments.length) throw authError('store-invalid')
      const { abandonments: _audit, ...base } = state
      for (const record of state.abandonments) {
        if (!record || Object.keys(record).sort().join() !== 'acknowledgment,at,bootId,id,operator,outcome,owner'
          || !text(record.id) || !Number.isSafeInteger(record.at) || record.at <= 0
          || !identity(record.operator) || !text(record.bootId)
          || !(record.outcome === 'unknown' && record.acknowledgment === 'possible-remote-completion-and-billing' && record.owner?.requests?.length
            || record.outcome === 'no-pending-requests' && record.acknowledgment === 'prior-boot-owner-retirement'
              && Array.isArray(record.owner?.requests) && record.owner.requests.length === 0 && record.owner.mode === 'startup'
            || record.outcome === 'no-pending-requests' && record.acknowledgment === 'aborted-sign-in-retirement'
              && Array.isArray(record.owner?.requests) && record.owner.requests.length === 0 && record.owner.mode === 'repair'
              && identity(record.owner.host) && authBinding(record.owner.authentication) && record.operator.bootId !== record.bootId)) throw authError('store-invalid')
        validate({ ...base, bootId: record.bootId, owner: record.owner })
        if (record.operator.bootId !== record.bootId && !priorWindowsOwner(record.bootId, record.operator, record.owner)) throw authError('store-invalid')
      }
    }
    return state
  }
  const store = await openProtectedStore(join(directory, '.pshermes-ownership'), {
    validate, reuseChecker: true, initialState: () => ({ version: 1, installation, bootId: self.bootId, commissioned: false, owner: null }),
  })
  // Process identity is a startup/ownership fence: it matters when an owner, launcher or
  // consumer is admitted or released. A per-request receipt is already fenced by the
  // owner nonce and the store lock, so it must not pay a PowerShell/WMI round trip
  // (~550 ms each) on every prompt.
  async function transaction(fn, allowPriorBoot = false, mode = 'batch', verifyProcesses = true) {
    return store.transaction(async tx => {
      if (tx.state.bootId !== self.bootId && !allowPriorBoot) throw authError('boot-changed')
      if (!verifyProcesses) return fn(tx)
      const execute = async () => {
        if (!same(await inspect(self.pid), self) || (!same(executor, self) && !same(await inspect(executor.pid), executor))) throw authError('owner-lost')
        return fn(tx)
      }
      if (mode === 'probe' && inspectProcess === inspectSystemProcess) return snapshots.run({ probe: true }, execute)
      if (process.platform !== 'win32' || inspectProcess !== inspectSystemProcess) return execute()
      if (!verifyProcesses) {
        // Receipts still need liveness, but one batch snapshot serves every check inside
        // this transaction instead of a PowerShell spawn per owner, request and executor.
        const live = [tx.state.owner?.host?.pid, ...(tx.state.owner?.requests ?? []).flatMap(item => [item.process?.pid, item.executor?.pid])]
          .filter(pid => pid !== undefined)
        if (!live.length) return execute()
        return snapshots.run(await inspectSystemProcesses([...new Set(live)]), execute)
      }
      const owner = tx.state.owner
      const snapshotOwner = allowPriorBoot && tx.state.bootId !== self.bootId && owner
        && priorWindowsOwner(tx.state.bootId, self, owner) ? null : owner
      const pids = [self.pid, executor.pid, snapshotOwner?.host?.pid, snapshotOwner?.launcher?.pid,
        ...(snapshotOwner?.consumers ?? []).map(item => item.process?.pid),
        ...(snapshotOwner?.requests ?? []).flatMap(item => [item.process.pid, item.executor?.pid])].filter(pid => pid !== undefined)
      return snapshots.run(await inspectSystemProcesses([...new Set(pids)]), execute)
    })
  }
  function owned(state, nonce) {
    if (!text(nonce) || state.owner?.nonce !== nonce) throw authError('owner-lost')
    return state.owner
  }
  async function alive(expected) {
    const current = await inspect(expected.pid)
    if (current && current.bootId !== self.bootId) throw authError('boot-changed')
    return same(current, expected)
  }
  async function hostOwner(state, nonce, allowClosing = false) {
    const owner = owned(state, nonce)
    if (owner.closing && !allowClosing) throw authError('owner-closing')
    if (!owner.host || !await alive(owner.host)) throw authError('owner-lost')
    return owner
  }
  async function assertRequestsKnown(owner) {
    for (const request of owner.requests) if (request.phase === 'uncertain' || !await alive(request.process)
      || (request.executor && !await alive(request.executor))) throw authError('request-uncertain')
  }
  const ownRequest = (owner, ticket, id) => owner.requests.find(value => value.id === id && value.ticket === ticket
    && same(value.process, self) && same(value.executor ?? value.process, executor))
  async function requestOwner(state, nonce, ticket, allowClosing = false) {
    const owner = await hostOwner(state, nonce, allowClosing)
    if (!same(ticket === null ? owner.host : owner.consumers.find(value => value.ticket === ticket)?.process, self)) throw authError('owner-lost')
    return owner
  }
  async function pendingRecoveryRegistration(state) {
    const record = state.abandonments?.findLast(record => record.bootId !== record.operator.bootId)
    if (record && !await hasReturningAuthentication(join(directory, '.pshermes-auth'),
      record.owner.authentication.registrationId, record.operator.bootId)) return record.owner.authentication.registrationId
  }
  return {
    assertAccountOperation: (nonce, { operation, registrationId }) => transaction(async tx => {
      const owner = owned(tx.state, nonce)
      if (owner.mode !== 'repair' || !same(owner.launcher, self)) throw authError('owner-lost')
      const required = await pendingRecoveryRegistration(tx.state)
      if (required && operation !== 'status' && (operation !== 'login' || registrationId !== required)) throw authError('reauth-required')
    }),
    abandonRequests: options => transaction(async tx => {
      if (!options || Object.keys(options).sort().join() !== 'acknowledgeUnknownOutcome,requestIds'
        || options.acknowledgeUnknownOutcome !== true || !Array.isArray(options.requestIds) || !options.requestIds.length
        || options.requestIds.some(id => !text(id)) || new Set(options.requestIds).size !== options.requestIds.length) throw authError('arguments-invalid')
      const owner = tx.state.owner
      if (!owner || !owner.requests.length || owner.requests.length !== options.requestIds.length
        || owner.requests.some(request => !options.requestIds.includes(request.id))) throw authError('recovery-mismatch')
      const priorBoot = tx.state.bootId !== self.bootId
      if (priorBoot) {
        // A proved Windows reboot also ends unadopted launches; retain their tickets in the audit.
        if (!priorWindowsOwner(tx.state.bootId, self, owner)) throw authError('boot-changed')
      } else {
        if (owner.consumers.some(consumer => consumer.process === null)) throw authError('owner-unknown')
        for (const process of ownerProcesses(owner)) if (await alive(process)) throw authError('owner-busy')
      }
      const authentication = await inspectAuthentication(join(directory, '.pshermes-auth'))
      if (priorBoot ? authentication.state !== 'reauth-required' || authentication.bootId !== tx.state.bootId
        : authentication.state !== 'stored') throw authError('reauth-required')
      if (!sameAuth(owner.authentication, { generation: authentication.generation, registrationId: authentication.active })) throw authError('adoption-required')
      const record = { id: randomUUID(), at: Date.now(), bootId: tx.state.bootId, operator: self, outcome: 'unknown',
        acknowledgment: 'possible-remote-completion-and-billing', owner }
      // Retire ownership and preserve its exact unknown evidence in the same durable commit.
      await tx.commit({ ...tx.state, bootId: self.bootId, owner: null, abandonments: [...(tx.state.abandonments ?? []), record] })
      return { auditId: record.id, requestIds: [...options.requestIds], outcome: 'unknown',
        ...(priorBoot ? { reauthorizationRequired: true, registrationId: authentication.active } : {}) }
    }, true),
    retireIdleOwner: options => transaction(async tx => {
      if (!options || Object.keys(options).sort().join() !== 'acknowledgePriorBootRetirement,previousBootId,registrationId'
        || options.acknowledgePriorBootRetirement !== true || !windowsTicks(options.previousBootId)
        || !text(options.registrationId)) throw authError('arguments-invalid')
      if (!tx.state.commissioned) throw authError('cutover-required')
      const owner = tx.state.owner
      if (!owner || owner.mode !== 'startup' || !owner.host || !owner.authentication || owner.requests.length) throw authError('recovery-mismatch')
      if (tx.state.bootId !== options.previousBootId || !priorWindowsOwner(tx.state.bootId, self, owner)) throw authError('boot-changed')
      const authentication = await inspectAuthentication(join(directory, '.pshermes-auth'))
      if (authentication.state !== 'reauth-required' || authentication.bootId !== tx.state.bootId) throw authError('reauth-required')
      if (authentication.active !== options.registrationId
        || !sameAuth(owner.authentication, { generation: authentication.generation, registrationId: authentication.active })) throw authError('adoption-required')
      await assertPendingReturningAuthentication(join(directory, '.pshermes-auth'), owner.authentication, self.bootId)
      const record = { id: randomUUID(), at: Date.now(), bootId: tx.state.bootId, operator: self, outcome: 'no-pending-requests',
        acknowledgment: 'prior-boot-owner-retirement', owner }
      await tx.commit({ ...tx.state, bootId: self.bootId, owner: null, abandonments: [...(tx.state.abandonments ?? []), record] })
      return { auditId: record.id, requestIds: [], outcome: record.outcome, reauthorizationRequired: true, registrationId: authentication.active }
    }, true),
    commission: verifyAbsent => transaction(async tx => {
      if (tx.state.owner) throw authError('owner-busy')
      if (tx.state.commissioned) return
      if (typeof verifyAbsent !== 'function' || await verifyAbsent() !== true) throw authError('cutover-required')
      await tx.commit({ ...tx.state, commissioned: true })
    }),
    reserve: (mode, accountIntent) => transaction(async tx => {
      if (!['startup', 'repair'].includes(mode)) throw authError('arguments-invalid')
      if (!tx.state.commissioned) throw authError('cutover-required')
      if (tx.state.bootId !== self.bootId) {
        // Geometry is the proof: a stale boot id must be strictly older than this one and
        // this process must have started after it. Anything else keeps the hard refusal.
        if (process.platform !== 'win32' || !windowsTicks(tx.state.bootId) || !windowsTicks(self.bootId)
          || BigInt(tx.state.bootId) >= BigInt(self.bootId)
          || [self, executor].some(value => value.bootId !== self.bootId || !windowsTicks(value.started)
            || BigInt(value.started) < BigInt(self.bootId))) throw authError('boot-changed')
        const owner = tx.state.owner
        if (owner) {
          // No process from a previous Windows boot can still be running, so the retained
          // owner is dead. Preserve it verbatim in the audit instead of stranding the
          // installation; a retained request still demands a fresh sign-in before use.
          const audit = { id: randomUUID(), at: Date.now(), bootId: tx.state.bootId, operator: self, owner,
            outcome: owner.requests.length ? 'unknown' : 'no-pending-requests',
            acknowledgment: owner.requests.length ? 'possible-remote-completion-and-billing' : 'prior-boot-owner-retirement' }
          await tx.commit({ ...tx.state, bootId: self.bootId, owner: null, abandonments: [...(tx.state.abandonments ?? []), audit] })
          if (owner.requests.length) throw authError('reauth-required')
        } else {
          const record = tx.state.abandonments?.findLast(item => item.bootId !== item.operator.bootId)
          if (record) {
            if (!windowsTicks(record.operator.bootId) || BigInt(record.operator.bootId) > BigInt(tx.state.bootId)
              || accountIntent.registrationId !== record.owner.authentication.registrationId) throw authError('reauth-required')
            if (!same(executor, self) && !same(await inspectDescendant(executor.pid, self), executor)) throw authError('owner-lost')
            await assertPendingReturningAuthentication(join(directory, '.pshermes-auth'), record.owner.authentication, record.operator.bootId)
          } else await tx.commit({ ...tx.state, bootId: self.bootId })
        }
      }
      if (tx.state.owner !== null) {
        // An aborted sign-in leaves a launcher-only repair reservation with no host and no
        // authentication. Nothing can adopt it, so keep it in the audit and take the slot.
        const stale = tx.state.owner
        if (stale.mode !== 'repair' || stale.host !== null || stale.authentication !== null
          || stale.consumers.length || stale.requests.length) throw authError('owner-busy')
        if (!same(stale.launcher, self) && await alive(stale.launcher)) throw authError('owner-busy')
        const audit = { id: randomUUID(), at: Date.now(), bootId: tx.state.bootId, operator: self, owner: stale,
          outcome: 'no-pending-requests', acknowledgment: 'aborted-sign-in-retirement' }
        await tx.commit({ ...tx.state, owner: null, abandonments: [...(tx.state.abandonments ?? []), audit] })
      }
      if (mode === 'startup' && await pendingRecoveryRegistration(tx.state)) throw authError('reauth-required')
      const nonce = randomUUID()
      await tx.commit({ ...tx.state, bootId: self.bootId, owner: { nonce, mode, launcher: self, host: null, consumers: [], closing: false, drained: false, authentication: null, requests: [] } })
      return nonce
    }, true),
    assertLauncher: nonce => transaction(async tx => {
      const owner = owned(tx.state, nonce)
      if (owner.mode !== 'startup' || owner.host !== null || !same(owner.launcher, self)) throw authError('owner-lost')
    }),
    claimHost: nonce => transaction(async tx => {
      const owner = owned(tx.state, nonce)
      if (owner.mode !== 'startup' || owner.host !== null || same(owner.launcher, self)
        || !await alive(owner.launcher)) throw authError('owner-lost')
      await tx.commit({ ...tx.state, owner: { ...owner, host: self } })
    }),
    assertClaimed: (nonce, pid) => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce)
      if (!same(owner.launcher, self) || owner.host.pid !== pid) throw authError('owner-lost')
    }),
    assertHost: nonce => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce)
      if (!same(owner.host, self)) throw authError('owner-lost')
    }),
    reserveConsumer: nonce => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce)
      if (!same(owner.host, self)) throw authError('owner-lost')
      const consumers = []
      for (const consumer of owner.consumers) {
        // Pending launches and unsettled requests cannot be retired, even after process exit.
        if (consumer.process === null || owner.requests.some(request => request.ticket === consumer.ticket)
          || await alive(consumer.process)) consumers.push(consumer)
      }
      const ticket = randomUUID()
      await tx.commit({ ...tx.state, owner: { ...owner, consumers: [...consumers, { ticket, process: null }] } })
      return ticket
    }),
    adoptConsumer: (nonce, ticket, pid, expected) => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce)
      const item = owner.consumers.find(value => value.ticket === ticket)
      if (!same(owner.host, self) || !item || item.process !== null) throw authError('owner-lost')
      const process = await inspect(pid)
      if (!process || process.bootId !== self.bootId || same(process, self) || same(process, owner.launcher)
        || (expected !== undefined && !same(process, expected))) throw authError('owner-lost')
      await tx.commit({ ...tx.state, owner: { ...owner, consumers: owner.consumers.map(value => value === item ? { ticket, process } : value) } })
      return process
    }),
    bindAuthentication: (nonce, binding) => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce)
      if (!same(owner.host, self)) throw authError('owner-lost')
      if (!authBinding(binding)) throw authError('arguments-invalid')
      if (owner.authentication && !sameAuth(owner.authentication, binding)) throw authError('adoption-required')
      if (!owner.authentication) await tx.commit({ ...tx.state, owner: { ...owner, authentication: { ...binding } } })
    }),
    findConsumerAncestor: () => transaction(async tx => {
      const owner = tx.state.owner
      if (!owner) throw authError('owner-lost')
      await hostOwner(tx.state, owner.nonce)
      for (const consumer of owner.consumers.toReversed()) {
        if (!consumer.process) continue
        try {
          if (same(await inspectDescendant(self.pid, consumer.process), self)) return { ...consumer.process }
        } catch { /* Only a successful OS ancestry proof grants delegation. */ }
      }
      throw authError('owner-lost')
    }),
    getRequestContext: () => transaction(async tx => {
      const owner = tx.state.owner
      if (!owner) throw authError('owner-lost')
      const ticket = same(owner.host, self) ? null : owner.consumers.find(value => same(value.process, self))?.ticket
      if (ticket === undefined) throw authError('owner-lost')
      await requestOwner(tx.state, owner.nonce, ticket)
      return { nonce: owner.nonce, ticket, binding: owner.authentication && { ...owner.authentication } }
    }),
    getAuthentication: (nonce, ticket) => transaction(async tx => {
      const owner = await requestOwner(tx.state, nonce, ticket)
      return owner.authentication && { ...owner.authentication }
    }),
    // Admission proof only: no receipt is created, so nothing needs a durable write and
    // the whole check runs without a commit or a process inspection.
    assertAdmission: (nonce, ticket, binding) => transaction(async tx => {
      const owner = await requestOwner(tx.state, nonce, ticket)
      if (!sameAuth(owner.authentication, binding)) throw authError('adoption-required')
      await assertRequestsKnown(owner)
      return { generation: owner.authentication.generation, registrationId: owner.authentication.registrationId }
    }, false, 'batch', false),
    beginRequest: (nonce, ticket, binding) => transaction(async tx => {
      const owner = await requestOwner(tx.state, nonce, ticket)
      if (!sameAuth(owner.authentication, binding)) throw authError('adoption-required')
      await assertRequestsKnown(owner)
      const id = randomUUID()
      await tx.commit({ ...tx.state, owner: { ...owner, requests: [...owner.requests, { id, ticket, process: self, phase: 'reserved',
        ...(!same(executor, self) ? { executor } : {}) }] } })
      return id
    }, false, 'batch', false),
    markRequestDispatched: (nonce, ticket, id) => transaction(async tx => {
      const owner = await requestOwner(tx.state, nonce, ticket)
      const request = ownRequest(owner, ticket, id)
      if (!request || request.phase !== 'reserved') throw authError('request-invalid')
      await assertRequestsKnown(owner)
      await tx.commit({ ...tx.state, owner: { ...owner, requests: owner.requests.map(value => value === request ? { ...value, phase: 'dispatched' } : value) } })
    }, false, 'batch', false),
    markRequestUncertain: (nonce, ticket, id) => transaction(async tx => {
      const owner = await requestOwner(tx.state, nonce, ticket, true)
      const request = ownRequest(owner, ticket, id)
      if (!request || !['dispatched', 'uncertain'].includes(request.phase)) throw authError('request-invalid')
      await tx.commit({ ...tx.state, owner: { ...owner, requests: owner.requests.map(value => value === request ? { ...value, phase: 'uncertain' } : value) } })
    }, false, 'batch', false),
    finishRequest: (nonce, ticket, id) => transaction(async tx => {
      const owner = await requestOwner(tx.state, nonce, ticket, true)
      const request = ownRequest(owner, ticket, id)
      if (!request) throw authError('request-invalid')
      if (request.phase === 'uncertain') throw authError('request-uncertain')
      await tx.commit({ ...tx.state, owner: { ...owner, requests: owner.requests.filter(value => value !== request) } })
    }, false, 'batch', false),
    sealHost: nonce => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce, true)
      if (!same(owner.host, self)) throw authError('owner-lost')
      if (!owner.closing) await tx.commit({ ...tx.state, owner: { ...owner, closing: true } })
    }),
    confirmShutdown: nonce => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce, true)
      if (!same(owner.host, self) || !owner.closing) throw authError('shutdown-unverified')
      if (owner.requests.length) throw authError('owner-busy')
      // Consumer exits are proved by the launcher's release, which runs after this Host's
      // fixed disposal budget; a live consumer still refuses there and keeps the fence.
      await tx.commit({ ...tx.state, owner: { ...owner, drained: true } })
    }),
    claimConsumer: (nonce, ticket) => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce)
      const item = owner.consumers.find(value => value.ticket === ticket)
      if (!item || item.process !== null || same(owner.host, self) || same(owner.launcher, self)) throw authError('owner-lost')
      await tx.commit({ ...tx.state, owner: { ...owner, consumers: owner.consumers.map(value => value === item ? { ticket, process: self } : value) } })
    }),
    assertConsumer: (nonce, ticket) => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce)
      if (!same(owner.consumers.find(value => value.ticket === ticket)?.process, self)) throw authError('owner-lost')
    }),
    // Probe mode bypasses the per-transaction snapshot, so the settle loop below can
    // observe a kill landing instead of re-reading one frozen answer.
    release: (nonce, { requireShutdown = false, settleMs = 0 } = {}) => transaction(async tx => {
      const owner = owned(tx.state, nonce)
      if (!same(owner.launcher, self)) throw authError('owner-lost')
      if (requireShutdown && (!owner.host || !owner.drained)) throw authError('shutdown-unverified')
      // A Host that initiated termination without waiting hands the proof here, outside
      // its fixed disposal budget; a survivor still refuses the release below.
      const settled = async () => {
        if (owner.host && await alive(owner.host)) return false
        for (const consumer of owner.consumers) {
          if (consumer.process === null || await alive(consumer.process)) return false
        }
        return true
      }
      const deadline = Date.now() + settleMs
      while (settleMs > 0 && !(await settled())) {
        if (Date.now() >= deadline) break
        await delay(100)
      }
      if (owner.requests.length || (owner.host && await alive(owner.host))) throw authError('owner-busy')
      for (const consumer of owner.consumers) {
        if (consumer.process === null || await alive(consumer.process)) throw authError('owner-busy')
      }
      await tx.commit({ ...tx.state, owner: null })
    }, false, settleMs > 0 ? 'probe' : 'batch'),
  }
}
