import fs from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { authError, openProtectedStore } from './central-auth-store.js'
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

/** Private lifecycle boundary, not a request-dispatch authorization or a legacy absence detector. */
export async function openHostOwnership({ directory }, { inspectProcess = inspectSystemProcess, processId = process.pid,
  requestProcessId = processId, inspectDescendant = inspectSystemDescendant } = {}) {
  if (!isAbsolute(directory) || canonical(await fs.realpath(directory)) !== canonical(directory)) throw authError('unsafe-path')
  const installation = canonical(directory)
  const snapshots = new AsyncLocalStorage()
  async function inspect(pid) {
    try {
      const snapshot = snapshots.getStore()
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
    if (!state || Object.keys(state).sort().join() !== 'bootId,commissioned,installation,owner,version'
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
    return state
  }
  const store = await openProtectedStore(join(directory, '.pshermes-ownership'), {
    validate, initialState: () => ({ version: 1, installation, bootId: self.bootId, commissioned: false, owner: null }),
  })
  async function transaction(fn) {
    return store.transaction(async tx => {
      if (tx.state.bootId !== self.bootId) throw authError('boot-changed')
      const execute = async () => {
        if (!same(await inspect(self.pid), self) || (!same(executor, self) && !same(await inspect(executor.pid), executor))) throw authError('owner-lost')
        return fn(tx)
      }
      if (process.platform !== 'win32' || inspectProcess !== inspectSystemProcess) return execute()
      const owner = tx.state.owner
      const pids = [self.pid, executor.pid, owner?.host?.pid, owner?.launcher?.pid,
        ...(owner?.consumers ?? []).map(item => item.process?.pid),
        ...(owner?.requests ?? []).flatMap(item => [item.process.pid, item.executor?.pid])].filter(pid => pid !== undefined)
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
  return {
    commission: verifyAbsent => transaction(async tx => {
      if (tx.state.owner) throw authError('owner-busy')
      if (tx.state.commissioned) return
      if (typeof verifyAbsent !== 'function' || await verifyAbsent() !== true) throw authError('cutover-required')
      await tx.commit({ ...tx.state, commissioned: true })
    }),
    reserve: mode => transaction(async tx => {
      if (!['startup', 'repair'].includes(mode)) throw authError('arguments-invalid')
      if (!tx.state.commissioned) throw authError('cutover-required')
      if (tx.state.owner) throw authError('owner-busy')
      const nonce = randomUUID()
      await tx.commit({ ...tx.state, owner: { nonce, mode, launcher: self, host: null, consumers: [], closing: false, drained: false, authentication: null, requests: [] } })
      return nonce
    }),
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
    beginRequest: (nonce, ticket, binding) => transaction(async tx => {
      const owner = await requestOwner(tx.state, nonce, ticket)
      if (!sameAuth(owner.authentication, binding)) throw authError('adoption-required')
      await assertRequestsKnown(owner)
      const id = randomUUID()
      await tx.commit({ ...tx.state, owner: { ...owner, requests: [...owner.requests, { id, ticket, process: self, phase: 'reserved',
        ...(!same(executor, self) ? { executor } : {}) }] } })
      return id
    }),
    markRequestDispatched: (nonce, ticket, id) => transaction(async tx => {
      const owner = await requestOwner(tx.state, nonce, ticket)
      const request = ownRequest(owner, ticket, id)
      if (!request || request.phase !== 'reserved') throw authError('request-invalid')
      await assertRequestsKnown(owner)
      await tx.commit({ ...tx.state, owner: { ...owner, requests: owner.requests.map(value => value === request ? { ...value, phase: 'dispatched' } : value) } })
    }),
    markRequestUncertain: (nonce, ticket, id) => transaction(async tx => {
      const owner = await requestOwner(tx.state, nonce, ticket, true)
      const request = ownRequest(owner, ticket, id)
      if (!request || !['dispatched', 'uncertain'].includes(request.phase)) throw authError('request-invalid')
      await tx.commit({ ...tx.state, owner: { ...owner, requests: owner.requests.map(value => value === request ? { ...value, phase: 'uncertain' } : value) } })
    }),
    finishRequest: (nonce, ticket, id) => transaction(async tx => {
      const owner = await requestOwner(tx.state, nonce, ticket, true)
      const request = ownRequest(owner, ticket, id)
      if (!request) throw authError('request-invalid')
      if (request.phase === 'uncertain') throw authError('request-uncertain')
      await tx.commit({ ...tx.state, owner: { ...owner, requests: owner.requests.filter(value => value !== request) } })
    }),
    sealHost: nonce => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce, true)
      if (!same(owner.host, self)) throw authError('owner-lost')
      if (!owner.closing) await tx.commit({ ...tx.state, owner: { ...owner, closing: true } })
    }),
    confirmShutdown: nonce => transaction(async tx => {
      const owner = await hostOwner(tx.state, nonce, true)
      if (!same(owner.host, self) || !owner.closing) throw authError('shutdown-unverified')
      if (owner.requests.length) throw authError('owner-busy')
      for (const consumer of owner.consumers) {
        if (consumer.process === null || await alive(consumer.process)) throw authError('owner-busy')
      }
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
    release: (nonce, { requireShutdown = false } = {}) => transaction(async tx => {
      const owner = owned(tx.state, nonce)
      if (!same(owner.launcher, self)) throw authError('owner-lost')
      if (requireShutdown && (!owner.host || !owner.drained)) throw authError('shutdown-unverified')
      if (owner.requests.length || (owner.host && await alive(owner.host))) throw authError('owner-busy')
      for (const consumer of owner.consumers) {
        if (consumer.process === null || await alive(consumer.process)) throw authError('owner-busy')
      }
      await tx.commit({ ...tx.state, owner: null })
    }),
  }
}
