import { relative, isAbsolute, sep, dirname } from 'node:path'
import { structuredPatch } from 'diff'

// shortcut: dsh ships `diff` and resolves it from its own install, use the SDK
// exporter if one appears.
const CONTEXT_LINES = 3
const TIMEOUT_MS = 100

const terminated = text => text === '' || text.endsWith('\n') ? text : `${text}\n`
const linesOf = (text, prefix) => (text === '' ? [] : text.slice(0, -1).split('\n')).map(line => prefix + line)

/** Native-shaped hunks between two texts; a timed-out comparison degrades to whole-file. */
function patchHunks(before, after) {
  const oldText = terminated(before ?? '')
  const newText = terminated(after)
  const patch = structuredPatch('', '', oldText, newText, undefined, undefined,
    { context: CONTEXT_LINES, timeout: TIMEOUT_MS })
  if (patch === undefined) {
    const removed = linesOf(oldText, '-')
    const added = linesOf(newText, '+')
    return { coarse: true, hunks: [{ oldStart: 1, oldLines: removed.length, newStart: 1, newLines: added.length, lines: [...removed, ...added] }] }
  }
  const hunks = patch.hunks.map(({ oldStart, oldLines, newStart, newLines, lines }) => ({ oldStart, oldLines, newStart, newLines, lines }))
  return { coarse: false, hunks }
}

const hunkSide = (lines, skip) => lines.filter(line => line[0] !== skip).map(line => line.slice(1))

/** Native argument keys: the stock diff card only renders root write/edit calls that use them. */
export function nativeToolArgs(name, args) {
  if (!args || typeof args !== 'object') return undefined
  if (name === 'write') {
    return typeof args.content === 'string' ? { file_path: args.path, content: args.content } : undefined
  }
  if (name !== 'edit' || !Array.isArray(args.edits) || !args.edits.length) return undefined
  const [first] = args.edits
  if (!first || typeof first.oldText !== 'string' || typeof first.newText !== 'string') return undefined
  // The card's applied hunks come from meta; this pair only satisfies the stock gate.
  return { file_path: args.path, old_string: first.oldText, new_string: first.newText }
}

/** Durable per-call diff metadata, or undefined when no verified change exists. */
export function changeMeta(record) {
  if (!record || typeof record.path !== 'string' || record.reason) return undefined
  const { path, before, after } = record
  if (before !== null && typeof before !== 'string') return undefined
  if (typeof after !== 'string' || before === after) return undefined
  const operation = before === null ? 'create' : 'update'
  if (before === null && after === '') return { diffs: [{ path, oldText: null, newText: '' }], operation, path, ...(record.partial === true ? {partial: true} : {}) }
  const diffs = patchHunks(before, after).hunks.map(hunk => {
    const kept = hunkSide(hunk.lines, '+')
    const keptAdded = hunkSide(hunk.lines, '-')
    return { path,
      oldText: kept.length ? `${kept.join('\n')}\n` : null,
      newText: keptAdded.length ? `${keptAdded.join('\n')}\n` : '' }
  })
  return { diffs, operation, path, ...(record.partial === true ? {partial: true} : {}) }
}

const displayOf = (cwd, path) => {
  if (typeof cwd !== 'string' || !cwd) return isAbsolute(path) ? path.split(sep).join('/') : path
  const rel = relative(cwd, path)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return undefined
  return rel.split(sep).join('/')
}

const countLines = hunks => {
  let added = 0
  let deleted = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) deleted++
    }
  }
  return { added, deleted }
}

/** First verified before-state against the last verified after-state for each path. */
export function turnChanges(records, { turn, cwd }) {
  const chains = new Map()
  for (const record of records ?? []) {
    if (!record || typeof record.path !== 'string') continue
    const display = displayOf(cwd, record.path)
    if (display === undefined) continue
    if (record.reason || (record.before !== null && typeof record.before !== 'string') || typeof record.after !== 'string') {
      chains.set(display, {broken: true})
      continue
    }
    const chain = chains.get(display)
    if (chain && record.partial === true) chain.partial = true
    if (!chain) chains.set(display, { before: record.before, after: record.after, partial: record.partial === true })
    else if (record.before !== chain.after) chain.broken = true
    else chain.after = record.after
  }
  const files = []
  const diffs = []
  const sorted = [...chains].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
  for (const [display, chain] of sorted) {
    if (chain.broken || chain.before === chain.after) continue
    let hunks = []
    let coarse = false
    if (!(chain.before === null && chain.after === '')) ({ hunks, coarse } = patchHunks(chain.before, chain.after))
    const { added, deleted } = countLines(hunks)
    files.push({ path: display, display, added, deleted })
    diffs.push({ kind: 'text', path: display, display, before: chain.before !== null, after: true, hunks, coarse,
      ...(chain.partial ? {partial: true} : {}) })
  }
  const coverage = failures(records, {cwd})
  return {
    ...(coverage.length ? {coverage} : {}),
    summary: { turn, cwd, files, total: files.length,
      added: files.reduce((sum, file) => sum + file.added, 0),
      deleted: files.reduce((sum, file) => sum + file.deleted, 0) },
    diffs,
  }
}

/** Every record or chain link whose change could not be trusted. */
export function failures(records, { cwd } = {}) {
  const list = (records ?? []).filter(record => record && typeof record.path === 'string')
  const absolute = list.find(record => isAbsolute(record.path))
  const base = cwd ?? (absolute ? dirname(absolute.path) : '')
  const out = []
  const chains = new Map()
  for (const record of list) {
    const display = displayOf(base, record.path) ?? record.path
    if (record.reason) { out.push({ path: display, reason: record.reason }); continue }
    if (record.before === undefined || typeof record.after !== 'string') continue
    const chain = chains.get(display)
    if (chain === undefined) { chains.set(display, record.after); continue }
    if (record.before !== chain) out.push({ path: display, reason: 'intervening-change' })
    else chains.set(display, record.after)
  }
  return out
}
