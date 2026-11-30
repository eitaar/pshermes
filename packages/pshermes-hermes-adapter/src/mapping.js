import { createHash } from 'node:crypto'
import { canonicalModelId } from '@pshermes/provider/model-id'
import { hostModule } from './host-modules.js'

/** Native history stays canonical; unfinished text is only a bounded display checkpoint. */
export function historyFingerprint(history) {
  if (!Array.isArray(history?.messages)) throw new Error('Hermes returned no history; recovery required')
  // `count` is the number of stored rows and `messages` their projection, which merges and hides
  // rows by design, so the two are expected to differ. The fingerprint covers the projection the
  // owner actually sees; a mismatched length is not evidence that history is missing.
  // shortcut: gateway display projection omits some raw tool outputs; use a native
  // transcript digest when Hermes exposes one for complete canonical comparison.
  return createHash('sha256').update(JSON.stringify(history.messages)).digest('hex')
}

/** The registration left a model id long before this Host started; a saved route still has one. */
export const canonicalView = view => view?.modelRoute === undefined || view.modelRoute.model === canonicalModelId(view.modelRoute.model)
  ? view
  : { ...view, modelRoute: { ...view.modelRoute, model: canonicalModelId(view.modelRoute.model) } }

export async function openMappings(ctx, harness = 'hermes') {
  const { defineDomain, domainTable } = await hostModule('@deepseek-ai/dsh-storage-domain')
  const { z } = await hostModule('zod')
  const spec = defineDomain({ name: `pshermes_${harness}`, version: 1, tables: {
    sessions: domainTable(z.object({ storedId: z.string().min(1), fingerprint: z.string(), pending: z.boolean(), sessionFile: z.string().min(1).optional(),
      accountIdentity: z.object({ clientId: z.string().min(1), subject: z.string().min(1) }).optional(),
      checkpoint: z.object({ turn: z.number().int().positive(), text: z.string().max(1_000_000) }).optional(),
      abandoned: z.object({ at: z.number(), reason: z.string().max(200),
        checkpoint: z.object({ turn: z.number().int().positive(), text: z.string().max(1_000_000) }).optional(),
      }).optional(),
    })),
    deletions: domainTable(z.object({
      header: z.object({ id: z.string().min(1), cwd: z.string().min(1), agentPreset: z.literal('pshermes-pi-owned') }).passthrough(),
      storedId: z.string().min(1).nullable(),
      nativeFile: z.object({ path: z.string().min(1), dev: z.string(), ino: z.string() }).nullable(),
    })),
    views: domainTable(z.object({ cwd: z.string().min(1),
      accountIdentity: z.object({ clientId: z.string().min(1), subject: z.string().min(1) }).optional(),
      modelRoute: z.object({ model: z.string().min(1), provider: z.string().min(1),
        reasoningEffort: z.enum(['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
      }).optional(),
    })),
  } })
  const domain = await ctx.storageDomain.open(spec)
  const table = domain.table('sessions')
  const views = domain.table('views')
  const deletions = domain.table('deletions')
  const writable = id => { if (deletions.get(id)) throw new Error('Session deletion is pending') }
  // One-time, idempotent: a view persisted under the legacy id names the same model once the
  // registration is gone from the identity, so it is rewritten in place rather than re-created.
  for (const [id, view] of views.entries()) {
    const next = canonicalView(view)
    if (next !== view && !deletions.get(id)) views.put(id, next)
  }
  const normalized = saved => {
    // Older idle rows shared one slot for live and abandoned text; archive it before the next write.
    if (saved?.abandoned && !saved.pending && saved.checkpoint && !saved.abandoned.checkpoint) {
      const { checkpoint, ...rest } = saved
      return { ...rest, abandoned: { ...saved.abandoned, checkpoint } }
    }
    return saved
  }
  return {
    get: id => normalized(table.get(id)),
    put: (id, value) => { writable(id); return table.put(id, spec.tables.sessions.valueSchema.parse(value)) },
    update: (id, fn) => { writable(id); return table.update(id, current => spec.tables.sessions.valueSchema.parse(fn(normalized(current)))) },
    entries: () => [...table.entries()],
    views: () => [...views.entries()].map(([id, view]) => [id, canonicalView(view)]),
    rememberView: (id, value) => { writable(id); return views.put(id, spec.tables.views.valueSchema.parse(canonicalView(value))) },
    updateView: (id, fn) => { writable(id); return views.update(id, current => spec.tables.views.valueSchema.parse(canonicalView(fn(canonicalView(current))))) },
    deletion: id => deletions.get(id), deletions: () => [...deletions.entries()],
    beginDeletion: (id, value) => deletions.put(id, spec.tables.deletions.valueSchema.parse(value)),
    async forget(id) { await table.delete(id); await views.delete(id) },
    finishDeletion: id => deletions.delete(id),
    close: () => domain.close(),
  }
}
