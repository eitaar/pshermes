import assert from 'node:assert/strict'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { probeSiwcNodeLoop } from './siwc-node-loop.mjs'

/** Private fixture IPC; no refresh token or central vault path reaches native code. */
export async function probePublicationNative() {
  const pending = new Map()
  const admittedEpochs = []
  let sequence = 0
  let receipt
  let adoptedGeneration
  const receive = message => {
    if (message.type !== 'reply') return
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    clearTimeout(request.timer)
    if (message.ok) request.resolve(message.result)
    else request.reject(Object.assign(new Error('fixture admission refused'), { code: message.code }))
  }
  process.on('message', receive)
  const rpc = (type, data = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('fixture IPC deadline')) }, 30000)
    pending.set(id, { resolve, reject, timer })
    process.send({ type, id, ...data })
  })
  const admit = async phase => {
    const next = await rpc('admit', { phase })
    const invalid = () => Object.assign(new Error('fixture access snapshot invalid'), { code: 'fixture/access-snapshot-invalid' })
    try {
      assert.deepEqual(Object.keys(next).sort(), ['epoch', 'expiresAt', 'generation'])
      assert.match(next.generation, /^[0-9a-f-]{36}$/)
      assert(Number.isSafeInteger(next.epoch) && next.epoch >= 0 && Number.isSafeInteger(next.expiresAt))
    } catch { throw invalid() }
    if (adoptedGeneration && next.generation !== adoptedGeneration) {
      throw Object.assign(new Error('fixture adoption required'), { code: 'fixture/adoption-required' })
    }
    receipt = next
    try { readAccess() } catch { throw invalid() }
    adoptedGeneration ??= next.generation
    admittedEpochs.push(receipt.epoch)
  }
  const readAccess = () => {
    const file = join(process.env.CODEX_CONTRACT_ROOT, 'siwc-access.json')
    assert(lstatSync(file).isFile() && !lstatSync(file).isSymbolicLink() && lstatSync(file).size < 4096)
    let snapshot
    try { snapshot = JSON.parse(readFileSync(file, 'utf8')) }
    catch { throw new Error('fixture access snapshot unavailable') }
    assert.deepEqual(Object.keys(snapshot).sort(), ['apiKey', 'epoch', 'expiresAt', 'generation', 'version'])
    assert.equal(snapshot.version, 1)
    assert.equal(snapshot.generation, receipt.generation)
    assert.equal(snapshot.epoch, receipt.epoch)
    assert.equal(snapshot.expiresAt, receipt.expiresAt)
    assert.match(snapshot.apiKey, /^fixture-siwc-central-access-[0-9]+$/)
    return snapshot.apiKey
  }
  try {
    const result = await probeSiwcNodeLoop('dsh', 'completed', {
      sessionId: process.env.SIWC_FIXTURE_SESSION_ID,
      start: () => admit('start'),
      beforeInput: index => admit('input-' + (index + 1)),
      readAccess,
      matches: authorization => rpc('wire-auth', { authorization }),
    })
    return { ...result, admittedEpochs }
  } finally {
    process.off('message', receive)
    for (const request of pending.values()) clearTimeout(request.timer)
    if (process.connected) process.disconnect()
  }
}
