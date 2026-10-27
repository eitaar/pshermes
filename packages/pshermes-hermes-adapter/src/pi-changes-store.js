import { hostModule } from './host-modules.js'

// shortcut: whole-record encoded cap, split per turn instead of per file if
// evidence ever grows past this.
const RECORD_CAP = 8 * 1024 * 1024
const KEY = '\u0000'

/** Retained Pi turn evidence: bounded, keyed by exact session and event sequence. */
export async function openChangeStore(ctx) {
  const { defineDomain, domainTable } = await hostModule('@deepseek-ai/dsh-storage-domain')
  const { z } = await hostModule('zod')
  const hunk = z.object({ oldStart: z.number().int().nonnegative(), oldLines: z.number().int().nonnegative(),
    newStart: z.number().int().nonnegative(), newLines: z.number().int().nonnegative(),
    lines: z.array(z.string().max(RECORD_CAP)) })
  const diff = z.object({ kind: z.literal('text'), path: z.string().min(1), display: z.string().min(1),
    before: z.boolean(), after: z.boolean(), hunks: z.array(hunk), coarse: z.boolean(), partial: z.boolean().optional() })
  const file = z.object({ path: z.string().min(1), display: z.string().min(1),
    added: z.number().int().nonnegative(), deleted: z.number().int().nonnegative() })
  const summary = z.object({ turn: z.number().int().positive(), cwd: z.string().min(1), files: z.array(file),
    total: z.number().int().nonnegative(), added: z.number().int().nonnegative(), deleted: z.number().int().nonnegative() })
  const spec = defineDomain({ name: 'pshermes_pi_changes', version: 1, tables: {
    turns: domainTable(z.object({ summary, diffs: z.array(diff),
      coverage: z.array(z.object({path: z.string().min(1), reason: z.string().min(1)})).optional() })),

  } })
  const domain = await ctx.storageDomain.open(spec)
  const table = domain.table('turns')
  const key = (sessionId, seq) => `${sessionId}${KEY}${seq}`
  return {
    readTurn(sessionId, seq) {
      return table.get(key(sessionId, seq))
    },
    async putTurn(sessionId, seq, changes) {
      const value = spec.tables.turns.valueSchema.parse(changes)
      if (Buffer.byteLength(JSON.stringify(value), 'utf8') > RECORD_CAP) {
        throw new Error('Pi change evidence is too large to retain for one turn')
      }
      await table.put(key(sessionId, seq), value)
    },
    async forgetTurn(sessionId, seq) {
      await table.delete(key(sessionId, seq))
    },
    async forget(sessionId) {
      const prefix = `${sessionId}${KEY}`
      for (const [stored] of [...table.entries()]) if (stored.startsWith(prefix)) await table.delete(stored)
    },
    close: () => domain.close(),
  }
}
