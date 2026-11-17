import { randomUUID } from 'node:crypto'
import { open, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { defect, harnesses } from './model-registry.js'

const fileName = '.pshermes-pending.json'
const kinds = ['none', 'credential', 'model']
// A later edit may raise a hold but never lower it; only verified activation clears one.
const rank = { none: 0, credential: 1, model: 2 }
const messages = {
  credential: 'キー変更の適用待ちです。ダッシュボードで適用してください',
  model: 'モデル構成の適用待ちです',
}
const allNone = () => ({ version: 1, holds: Object.fromEntries(harnesses.map(harness => [harness, 'none'])) })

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
  return { version: 1, holds }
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

export async function setPending(directory, harness, kind) {
  if (!harnesses.includes(harness) || !kinds.includes(kind)) defect('pending', 'invalid runtime or hold kind')
  await serialized(directory, async () => {
    const pending = await readPending(directory)
    pending.holds[harness] = rank[kind] > rank[pending.holds[harness]] ? kind : pending.holds[harness]
    await writePending(directory, pending)
  })
}

/** Clears only after verified activation of the runtime's own configuration. */
export async function clearPending(directory, harness) {
  if (!harnesses.includes(harness)) defect('pending', 'invalid runtime')
  await serialized(directory, async () => {
    const pending = await readPending(directory)
    pending.holds[harness] = 'none'
    await writePending(directory, pending)
  })
}

/** Composer-facing refusal for a held runtime; an unaffected or unknown runtime is never held. */
export function admissionHoldMessage(holds, harness) {
  const kind = holds?.[harness]
  return kind === 'credential' || kind === 'model' ? { kind, message: messages[kind] } : undefined
}
