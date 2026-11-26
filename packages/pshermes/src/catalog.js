import { discoverProviderModels } from '@pshermes/hermes-adapter/model-discovery'

// The issued ID, not configuration order, carries the billing choice through every harness.
// Model IDs may themselves contain slashes. A new SIWC registration is a new offering.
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
    const prefix = registrationId ? `${connection.id}@${registrationId}` : connection.id
    const models = new Map()
    for (const { model, endpoints, levels } of result.candidates) {
      const declared = registrationId ? levels : levels ?? connection.reasoningLevels
      if (model) models.set(model, { id: `${prefix}/${model}`, model, ...(declared ? { levels: declared } : {}), endpoints: registrationId ? ['/v1/responses'] : endpoints ?? ['/v1/chat/completions'] })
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
      const slash = id.indexOf('/')
      if (slash < 1) return undefined
      const name = id.slice(0, slash).split('@')[0]
      if (!Object.hasOwn(connections, name)) return undefined
      const connection = connections[name]
      const snapshot = await (loading.get(name) ?? snapshots.get(name) ?? refresh(connection))
      const offer = snapshot.models.find(m => m.id === id)
      if (offer) return { ...offer, connection, registrationId: snapshot.registrationId, snapshot }
    },
    refuse(target) {
      if (snapshots.get(target.connection.id) === target.snapshot) snapshots.set(target.connection.id, { ...target.snapshot, models: [], failure: 'unauthorized' })
    },
  }
}
