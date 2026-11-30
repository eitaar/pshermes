import { discoverProviderModels } from './model-discovery.js'
import { modelIdParts } from './model-id.js'

// The issued ID, not configuration order, carries the billing choice through every harness.
// Model IDs may themselves contain slashes. The id is `<connection>/<model>`: the SIWC registration
// a request must be authorized under lives in the snapshot, never in the identity, because it is a
// new record on every login.
export function createCatalog({ connections, siwc, transport }) {
  const snapshots = new Map(), loading = new Map()
  async function read(connection) {
    const previous = snapshots.get(connection.id)
    const signal = AbortSignal.timeout(12000)
    let registrationId, accessToken
    if (connection.auth === 'siwc') {
      try { ({ registrationId, accessToken } = await siwc.authorize({ signal })) }
      catch { return { models: [], failure: 'credential-unavailable', confirmedAt: null } }
    }
    const result = await discoverProviderModels({ provider: { baseUrl: connection.baseUrl, auth: connection.auth === 'siwc' ? 'chatgpt' : 'api-key' },
      apiKey: connection.apiKey, accessToken, fetch: (url, init) => transport(url, { ...init, redirect: 'error', signal }) })
    if (!result.ok) {
      if (result.reason === 'unreachable' && previous && previous.registrationId === registrationId) return { ...previous, failure: result.reason }
      return { models: [], registrationId, failure: result.reason, confirmedAt: null }
    }
    const models = new Map()
    for (const { model, endpoints, levels } of result.candidates) {
      const declared = registrationId ? levels : levels ?? connection.reasoningLevels
      // `siwc` marks the plan offering a harness must treat as ChatGPT-backed; the id no longer
      // says it, so the row does.
      if (model) models.set(model, { id: `${connection.id}/${model}`, model, ...(registrationId === undefined ? {} : { siwc: true }),
        ...(declared ? { levels: declared } : {}), endpoints: registrationId ? ['/v1/responses'] : endpoints ?? ['/v1/chat/completions'] })
    }
    return { models: [...models.values()], registrationId, confirmedAt: Date.now(), failure: null }
  }
  function refresh(connection) {
    if (!loading.has(connection.id)) loading.set(connection.id, read(connection)
      .then(snapshot => { snapshots.set(connection.id, snapshot); return snapshot }).finally(() => loading.delete(connection.id)))
    return loading.get(connection.id)
  }
  const status = () => [...snapshots].map(([connectionId, { confirmedAt, failure, models }]) => ({ connectionId, confirmedAt, failure, models }))
  return {
    status,
    refreshConnection: refresh,
    async refresh() { await Promise.all(Object.values(connections).map(refresh)); return status() },
    async resolve(id) {
      const parts = modelIdParts(id)
      if (parts === undefined || !Object.hasOwn(connections, parts.connection)) return undefined
      const connection = connections[parts.connection]
      const snapshot = await (loading.get(parts.connection) ?? snapshots.get(parts.connection) ?? refresh(connection))
      // A legacy id names the registration it was minted under. Only the live binding may authorize
      // a request, so a stale one is refused here rather than resolved against another snapshot.
      if (parts.registration !== undefined && parts.registration !== snapshot.registrationId) return undefined
      const offer = snapshot.models.find(m => m.model === parts.model)
      if (offer) return { ...offer, connection, registrationId: snapshot.registrationId, snapshot }
    },
    refuse(target) {
      if (snapshots.get(target.connection.id) === target.snapshot) snapshots.set(target.connection.id, { ...target.snapshot, models: [], failure: 'unauthorized' })
    },
  }
}
