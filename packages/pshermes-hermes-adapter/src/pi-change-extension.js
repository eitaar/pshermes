// Runs inside a pshermes-owned Pi child. It observes the standard write/edit
// operations and never decides whether a tool may run: Pi's own gates, mutation
// queue and policies stay authoritative. A conflicting extension can prevent
// loading; unsupported tools receive no evidence.
import { createWriteToolDefinition, createEditToolDefinition } from '@earendil-works/pi-coding-agent'
import { constants } from 'node:fs'
import { access, mkdir, readFile, writeFile, lstat, realpath, open } from 'node:fs/promises'
import { dirname, relative, isAbsolute, sep } from 'node:path'

const SIDE_CAP = 1024 * 1024
const TURN_CAP = 8 * 1024 * 1024
// Optional evidence stays within a conservative encoded-history budget; native RPC is not display-capped.
const RPC_CAP = 16_000_000 - 1024

export default function (pi) {
  const evidence = new Map()
  let retainedBytes = 0
  const inside = (root, path) => {
    const rel = relative(root, path)
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
  }
  // shortcut: parent-directory realpath confinement; a symlinked file inside the
  // workspace is excluded by the non-regular check instead of being resolved.
  const snapshot = async (path, cwd) => {
    try {
      if (!inside(await realpath(cwd), await realpath(dirname(path)))) return { reason: 'outside-workspace' }
      let stat
      try { stat = await lstat(path) } catch (error) { if (error.code === 'ENOENT') return { text: null }; throw error }
      if (!stat.isFile() || stat.isSymbolicLink()) return { reason: 'not-regular' }
      const handle = await open(path, 'r')
      try {
        const before = await handle.stat()
        if (!before.isFile()) return { reason: 'not-regular' }
        if (before.size > SIDE_CAP) return { reason: 'size-limit' }
        const buffer = Buffer.alloc(SIDE_CAP + 1)
        let used = 0
        while (used < buffer.length) {
          const { bytesRead } = await handle.read(buffer, used, buffer.length - used, null)
          if (!bytesRead) break
          used += bytesRead
        }
        if (used > SIDE_CAP) return { reason: 'size-limit' }
        const bytes = buffer.subarray(0, used)
        if (bytes.includes(0)) return { reason: 'binary' }
        // ignoreBOM keeps a real BOM in the compared text, unlike the default decoder.
        return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
      } finally { await handle.close() }
    } catch { return { reason: 'capture-unavailable' } }
  }

  for (const factory of [createWriteToolDefinition, createEditToolDefinition]) {
    const stock = factory(process.cwd())
    pi.registerTool({ ...stock, async execute(id, input, signal, onUpdate, ctx) {
      const operations = {
        mkdir: dir => mkdir(dir, { recursive: true }).then(() => {}),
        access: path => access(path, constants.R_OK | constants.W_OK),
        readFile: path => readFile(path),
        async writeFile(path, content) {
          // Pi owns this callback's surrounding native mutation queue.
          const before = await snapshot(path, ctx.cwd)
          try {
            await writeFile(path, content, 'utf8')
          } finally {
            const after = await snapshot(path, ctx.cwd)
            const reason = before.reason ?? after.reason
            const record = { nativeSessionId: ctx.sessionManager.getSessionId(), toolCallId: id, path }
            const bytes = reason ? 0 : Buffer.byteLength(before.text ?? '', 'utf8') + Buffer.byteLength(after.text ?? '', 'utf8')
            if (reason) record.reason = reason
            else if (retainedBytes + bytes > TURN_CAP) record.reason = 'turn-limit'
            else if (after.text !== content) record.reason = 'intervening-change'
            else {
              record.before = before.text
              record.after = after.text
              retainedBytes += bytes
            }
            evidence.set(id, record)
          }
        },
      }
      return factory(ctx.cwd, { operations }).execute(id, input, signal, onUpdate, ctx)
    } })
  }

  pi.on('tool_result', (event, ctx) => {
    let record = evidence.get(event.toolCallId)
    if (!record) return
    evidence.delete(event.toolCallId)
    if (event.isError && typeof record.after === 'string' && record.before !== record.after) record.partial = true
    // Pi repeats tool results in agent_end and get_entries; budget the whole history plus this result.
    if (typeof record.after === 'string' && Buffer.byteLength(JSON.stringify({entries: ctx.sessionManager.getEntries(),
      next: {...event, details: {...(event.details ?? {}), pshermesChange: record}}}), 'utf8') > RPC_CAP) {
      const {before, after, ...rest} = record
      retainedBytes -= Buffer.byteLength(before ?? '', 'utf8') + Buffer.byteLength(after, 'utf8')
      record = {...rest, reason: 'rpc-limit'}
    }
    return { details: { ...(event.details ?? {}), pshermesChange: record } }
  })
  pi.on('before_agent_start', () => { retainedBytes = 0 })
  pi.on('session_shutdown', () => { evidence.clear() })
}
