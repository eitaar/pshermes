/**
 * The runtime's own slash commands, in the dsh command menu.
 *
 * A Pi- or Hermes-owned conversation still runs the other runtime's loop, so
 * its commands are the ones the owner can use. dsh's registry already supports
 * per-agent shadowing, so these definitions live in the Agent's own scope and
 * never appear in a native conversation.
 *
 * Names reserved by dsh are namespaced (for example `/hermes-model`) so host
 * commands cannot collide with the stock client-only command contributions.
 *
 * @module pshermes-hermes-adapter/runtime-commands
 */
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Register one runtime's command catalog for one externally owned Agent.
 *
 * The catalog is fetched by the caller's `list`, so a runtime that has to start
 * something to answer can do it once, on demand. `refresh()` is idempotent:
 * repeated calls register only names that appeared since the last attempt,
 * which lets a lazily started runtime publish its catalog once the view is ready.
 *
 * @param ctx - adapter context, used to detect the command registry.
 * @param agentCtx - the Agent's scoped context; registrations belong to it.
 * @param options.agent - the owned Agent whose effective names are checked.
 * @param options.list - returns `{name, description, hint?}[]` for the runtime.
 * @param options.run - executes one command, returning text or a dsh command result.
 * @param options.label - runtime label used in fallback messages.
 * @param options.log - logger for a catalog that could not be read.
 * @returns `{ refresh, dispose }`, or undefined when no registry is mounted.
 */
export async function mountRuntimeCommands(ctx, agentCtx, options = {}) {
  const registry = typeof ctx.get === 'function' ? ctx.get('commands') : undefined
  if (registry === undefined || agentCtx === undefined || typeof agentCtx.plugin !== 'function') return undefined
  if (typeof options.list !== 'function' || typeof options.run !== 'function') return undefined
  const label = options.label ?? 'the runtime'
  const taken = new Set((typeof registry.list === 'function' ? registry.list(options.agent) : []).map(entry => entry.name))
  const registered = new Map()
  let disposed = false
  let ready = false
  let refreshing
  let scoped
  const fiber = agentCtx.plugin({
    name: 'pshermes-runtime-commands',
    inject: ['commands'],
    apply(context) { scoped = context },
  })
  await fiber

  const describe = entry => {
    const text = typeof entry.description === 'string' ? entry.description.trim() : ''
    return text === '' ? `${label} command /${entry.name}` : entry.description
  }

  const register = (entry, handler) => {
    if (registered.has(entry?.name) || typeof entry?.name !== 'string' || !NAME.test(entry.name)) return
    // Stock /model and /file live only in the client: a host collision rejects the entire popup.
    const name = taken.has(entry.name) || ['model', 'file'].includes(entry.name)
      ? `${options.label?.toLowerCase() ?? 'runtime'}-${entry.name}` : entry.name
    const definition = { name, description: describe(entry), input: { hint: entry.hint || '[arguments]' }, handler }
    registered.set(entry.name, scoped.commands.register(definition))
  }

  const refresh = () => {
    if (disposed || scoped === undefined) return Promise.resolve({ added: 0 })
    return refreshing ??= readCatalog().finally(() => { refreshing = undefined })
  }
  const readCatalog = async () => {
    let entries
    try {
      entries = await options.list()
    } catch (error) {
      // A missing catalog must not break the conversation; it only means the
      // menu keeps whatever this runtime published before.
      options.log?.(`could not read ${label} commands: ${String(error?.message ?? error)}`)
      return { added: 0 }
    }
    if (disposed || !Array.isArray(entries)) return { added: 0 }
    ready = true
    let added = 0
    for (const entry of entries) {
      if (registered.has(entry?.name)) continue
      register(entry, async invocation => {
        try {
          const result = await options.run(entry.name, invocation.rawInput ?? '', invocation.signal)
          return typeof result === 'string' ? { kind: 'success', text: result } : result
        } catch (error) {
          return { kind: 'error', text: `/${entry.name}: ${String(error?.message ?? error)}` }
        }
      })
      if (registered.has(entry?.name)) added += 1
    }
    return { added }
  }

  const dispose = async () => {
    disposed = true
    for (const remove of registered.values()) remove()
    registered.clear()
    await fiber.dispose()
  }
  return { refresh, dispose, get ready() { return ready } }
}

/** Render one Hermes `commands.catalog` reply as menu entries. */
export function hermesCommands(catalog) {
  if (!catalog || typeof catalog !== 'object') return []
  const skills = new Set(Object.keys(catalog.skills ?? {}))
  const subcommands = catalog.sub && typeof catalog.sub === 'object' ? catalog.sub : {}
  const entries = []
  for (const pair of Array.isArray(catalog.pairs) ? catalog.pairs : []) {
    const key = Array.isArray(pair) ? pair[0] : undefined
    if (typeof key !== 'string') continue
    const name = key.replace(/^\//, '').toLowerCase()
    if (!name || key.startsWith('skill:') || skills.has(key)) continue
    const subs = Array.isArray(subcommands[key]) ? subcommands[key].filter(part => typeof part === 'string') : []
    const entry = { name, description: Array.isArray(pair) && typeof pair[1] === 'string' ? pair[1] : '' }
    if (subs.length > 0) entry.hint = `<${subs.join('|')}>`
    entries.push(entry)
  }
  return entries
}

/** Render one Pi `get_commands` reply as menu entries (skills stay in the skill menu). */
export function piCommands(reply) {
  let list = []
  if (Array.isArray(reply?.commands)) list = reply.commands
  else if (Array.isArray(reply)) list = reply
  return list
    .filter(entry => entry && typeof entry.name === 'string' && entry.source !== 'skill')
    .map(entry => ({ name: entry.name, description: typeof entry.description === 'string' ? entry.description : '' }))
}
