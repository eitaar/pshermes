import { randomUUID } from 'node:crypto'
import { open, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { defect, harnesses } from './model-registry.js'

const fileName = '.pshermes-pending.json'
const kinds = ['none', 'startup-drift', 'credential', 'model']
// A later edit may raise a hold but never lower it; only verified activation clears one.
// Drift ranks lowest so the first apply's own hold outranks it and inherits its clear.
const rank = { none: 0, 'startup-drift': 1, credential: 2, model: 3 }
const messages = {
  'startup-drift': 'ネイティブ設定が適用内容と異なります。ダッシュボードで適用してください',
  credential: 'キー変更の適用待ちです。ダッシュボードで適用してください',
  model: 'モデル構成の適用待ちです',
}
const allNone = () => ({ version: 1, holds: Object.fromEntries(harnesses.map(harness => [harness, 'none'])),
  generations: Object.fromEntries(harnesses.map(harness => [harness, 0])) })

export async function readPending(directory) {
  let source
  try { source = await readFile(join(directory, fileName), 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return allNone()
    defect('pending', 'cannot read pending state file')
  }
  let parsed
  try { parsed = JSON.parse(source) } catch { defect('pending', 'invalid JSON') }
  if (parsed?.version !== 1 || typeof parsed.holds !== 'object' || parsed.holds === null || Array.isArray(parsed.holds)) {
    defect('pending', 'invalid pending state')
  }
  const holds = Object.fromEntries(harnesses.map(harness =>
    [harness, Object.hasOwn(parsed.holds, harness) ? parsed.holds[harness] : 'none']))
  if (!Object.values(holds).every(kind => kinds.includes(kind))) defect('pending', 'invalid pending state')
  if (parsed.generations !== undefined && (typeof parsed.generations !== 'object'
    || parsed.generations === null || Array.isArray(parsed.generations))) defect('pending', 'invalid pending generations')
  const generations = Object.fromEntries(harnesses.map(harness =>
    [harness, Object.hasOwn(parsed.generations ?? {}, harness) ? parsed.generations[harness] : 0]))
  if (!Object.values(generations).every(value => Number.isSafeInteger(value) && value >= 0)) {
    defect('pending', 'invalid pending generations')
  }
  const activation = parsed.dshActivation
  if (activation !== undefined && (activation === null || typeof activation !== 'object' || Array.isArray(activation)
    || !Number.isSafeInteger(activation.generation) || activation.generation < 0
    || typeof activation.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(activation.fingerprint))) {
    defect('pending', 'invalid dsh activation evidence')
  }
  return { version: 1, holds, generations, ...(activation === undefined ? {} : {
    dshActivation: { generation: activation.generation, fingerprint: activation.fingerprint },
  }) }
}

async function writePending(directory, pending) {
  const file = join(directory, `.pshermes-${randomUUID()}.tmp`)
  const handle = await open(file, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(pending, null, 2) + '\n', 'utf8')
    await handle.sync()
  } finally { await handle.close() }
  try { await rename(file, join(directory, fileName)) } finally { await rm(file, { force: true }) }
}

// Overlapping writers are chained per pending file, so a stale raise cannot overwrite a higher hold.
const writes = new Map()
function serialized(directory, operation) {
  const key = join(directory, fileName)
  const run = (writes.get(key) ?? Promise.resolve()).then(operation)
  const tail = run.catch(() => {})
  writes.set(key, tail)
  tail.then(() => { if (writes.get(key) === tail) writes.delete(key) })
  return run
}

/**
 * A publication and the pending-state evidence it implies share the per-directory writer, so no
 * concurrent raise can land between the published bytes and the generation staged for them.
 * `operation(pending, stage)` may call `stage(holds)` to make holds durable on their own, which is
 * what keeps evidence a later retry can no longer see. It then returns `{ dshActivation?, holds? }`,
 * applied to the same document; a throw writes nothing more.
 */
export async function withPendingWriter(directory, operation) {
  return serialized(directory, async () => {
    const pending = await readPending(directory)
    // A harness staged once is not applied again by the final write: the kind is raise-only, but its
    // generation would advance twice for one publication and break the clear fence.
    const staged = new Set()
    const stage = async holds => {
      const entries = Object.entries(holds).filter(([harness]) => !staged.has(harness))
      if (!entries.length) return
      for (const [harness, kind] of entries) {
        applyKind(pending, harness, kind)
        staged.add(harness)
      }
      await writePending(directory, pending)
    }
    const { dshActivation, holds = {} } = await operation(pending, stage)
    if (dshActivation) pending.dshActivation = dshActivation
    for (const [harness, kind] of Object.entries(holds)) if (!staged.has(harness)) applyKind(pending, harness, kind)
    await writePending(directory, pending)
  })
}

const applyKind = (pending, harness, kind) => {
  if (!harnesses.includes(harness) || !kinds.includes(kind)) defect('pending', 'invalid runtime or hold kind')
  pending.holds[harness] = rank[kind] > rank[pending.holds[harness]] ? kind : pending.holds[harness]
  if (kind !== 'none') {
    if (pending.generations[harness] === Number.MAX_SAFE_INTEGER) defect('pending', 'generation exhausted')
    pending.generations[harness]++
  }
}

export async function setPending(directory, harness, kind) {
  await serialized(directory, async () => {
    const pending = await readPending(directory)
    applyKind(pending, harness, kind)
    await writePending(directory, pending)
  })
}

/**
 * Drift is a Host-wide fact: every runtime's projected native files are behind the registry, so
 * every runtime is held instead of only the one whose file was edited.
 */
export async function raiseStartupDrift(directory) {
  for (const harness of harnesses) await setPending(directory, harness, 'startup-drift')
}

/** Associate the published bytes with the generation captured before apply preflight. */
export async function stageDshActivation(directory, generation, fingerprint) {
  try {
    await serialized(directory, async () => {
      const pending = await readPending(directory)
      pending.dshActivation = { generation, fingerprint }
      await writePending(directory, pending)
    })
  } catch { defect('pending', 'could not stage dsh activation') }
}

/** Clears only after verified activation of the runtime's own configuration. */
export async function clearPending(directory, harness, expectedGeneration) {
  if (!harnesses.includes(harness)) defect('pending', 'invalid runtime')
  return serialized(directory, async () => {
    const pending = await readPending(directory)
    if (expectedGeneration !== undefined && pending.generations[harness] !== expectedGeneration) return { cleared: false }
    pending.holds[harness] = 'none'
    if (harness === 'dsh') delete pending.dshActivation
    await writePending(directory, pending)
    return { cleared: true }
  })
}

/** Composer-facing refusal for a held runtime; an unaffected or unknown runtime is never held. */
export function admissionHoldMessage(holds, harness) {
  const kind = holds?.[harness]
  return kind === 'startup-drift' || kind === 'credential' || kind === 'model' ? { kind, message: messages[kind] } : undefined
}
