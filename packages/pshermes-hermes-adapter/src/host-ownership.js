import fs from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { authError, openProtectedStore } from './central-auth-store.js'
import { inspectSystemProcess } from './process-identity.js'

const canonical = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
const text = value => typeof value === 'string' && value.length > 0 && value.length < 1024
const identity = value => value && Object.keys(value).sort().join() === 'bootId,pid,started'
  && Number.isSafeInteger(value.pid) && value.pid > 0 && text(value.started) && text(value.bootId)
const same = (left, right) => identity(left) && identity(right)
  && left.pid === right.pid && left.started === right.started && left.bootId === right.bootId

/** Private lifecycle boundary, not a request-dispatch authorization or a legacy absence detector. */
export async function openHostOwnership({ directory }, { inspectProcess = inspectSystemProcess, processId = process.pid } = {}) {
  if (!isAbsolute(directory) || canonical(await fs.realpath(directory)) !== canonical(directory)) throw authError('unsafe-path')
  const installation = canonical(directory)
  async function inspect(pid) {
    try {
      const value = await inspectProcess(pid)
      if (value !== null && (!identity(value) || value.pid !== pid)) throw authError('owner-unknown')
      return value
    } catch { throw authError('owner-unknown') }
  }
  const self = await inspect(processId)
  if (!self) throw authError('owner-unknown')
  function validate(state) {
    if (!state || Object.keys(state).sort().join() !== 'bootId,commissioned,installation,owner,version'
      || state.version !== 1 || state.installation !== installation || !text(state.bootId)
      || typeof state.commissioned !== 'boolean' || (!state.commissioned && state.owner !== null)
      || (state.owner !== null && (Object.keys(state.owner).sort().join() !== 'consumers,host,launcher,mode,nonce'
        || !text(state.owner.nonce) || !identity(state.owner.launcher) || state.owner.launcher.bootId !== state.bootId
        || !['startup', 'repair'].includes(state.owner.mode)
        || (state.owner.host !== null && (!identity(state.owner.host) || state.owner.host.bootId !== state.bootId))
        || !Array.isArray(state.owner.consumers)
        || state.owner.consumers.some(item => !item || Object.keys(item).sort().join() !== 'process,ticket' || !text(item.ticket)
          || (item.process !== null && (!identity(item.process) || item.process.bootId !== state.bootId)))
        || (state.owner.host === null && state.owner.consumers.length !== 0)
        || new Set(state.owner.consumers.map(item => item.ticket)).size !== state.owner.consumers.length
        || (state.owner.mode === 'repair' && (state.owner.host !== null || state.owner.consumers.length))))) throw authError('store-invalid')
    return state
  }
  const store = await openProtectedStore(join(directory, '.pshermes-ownership'), {
    validate, initialState: () => ({ version: 1, installation, bootId: self.bootId, commissioned: false, owner: null }),
  })
  async function transaction(fn) {
    return store.transaction(async tx => {
      if (tx.state.bootId !== self.bootId) throw authError('boot-changed')
      if (!same(await inspect(self.pid), self)) throw authError('owner-lost')
      return fn(tx)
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
  async function hostOwner(state, nonce) {
    const owner = owned(state, nonce)
    if (!owner.host || !await alive(owner.host)) throw authError('owner-lost')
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
      await tx.commit({ ...tx.state, owner: { nonce, mode, launcher: self, host: null, consumers: [] } })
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
      const ticket = randomUUID()
      await tx.commit({ ...tx.state, owner: { ...owner, consumers: [...owner.consumers, { ticket, process: null }] } })
      return ticket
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
    release: nonce => transaction(async tx => {
      const owner = owned(tx.state, nonce)
      if (!same(owner.launcher, self)) throw authError('owner-lost')
      if (owner.host && await alive(owner.host)) throw authError('owner-busy')
      for (const consumer of owner.consumers) {
        if (consumer.process === null || await alive(consumer.process)) throw authError('owner-busy')
      }
      await tx.commit({ ...tx.state, owner: null })
    }),
  }
}
