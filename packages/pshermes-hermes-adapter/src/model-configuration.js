import { readFile, lstat, mkdir, rename, rm, realpath } from 'node:fs/promises'
import { isAbsolute, join, dirname, resolve } from 'node:path'
import { parseEnv, isDeepStrictEqual } from 'node:util'
import { parseDocument, isMap, isSeq } from 'yaml'
import { stagePrivateFile } from '@pshermes/provider/private-file'
import { localProvider as catalogProvider } from '@pshermes/provider/local-model-capabilities'
import { modelIdParts } from '@pshermes/provider/model-id'
import { CHAT_ROW, LOCAL, LOOPBACK_PROVIDER, canonicalRegistry, defect, envKey, harnesses, protocols, validateRegistry } from './model-registry.js'

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const empty = value => object(value) && Object.keys(value).length === 0
/** The native provider name the loopback row carries, per harness. */
export const localNativeProvider = harness => harness === 'hermes' ? `custom:${LOOPBACK_PROVIDER}` : LOOPBACK_PROVIDER
const ownershipName = '.pshermes-model-ownership.json'
/** The manifest that tells Apply a first publication from a recovery of an activated one. */
export const ownershipManifestName = ownershipName
// The root Pi and dsh already read; Hermes needs it declared explicitly to resolve those skills.
const SHARED_SKILL_ROOT = '~/.agents/skills'

function yamlDocument(source, location, native = false) {
  try {
    const document = parseDocument(source, { uniqueKeys: true, strict: true, stringKeys: true, prettyErrors: false,
      customTags: native ? [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }] : [],
    })
    if (document.errors.length || document.warnings.length) defect(location, 'invalid YAML syntax or tag')
    document.toJS({ maxAliasCount: 0 })
    return document
  } catch { defect(location, 'invalid YAML syntax, duplicate key or alias') }
}
const parseRegistry = source => yamlDocument(source, 'registry').toJS({ maxAliasCount: 0 })
function json(source, location) {
  try {
    // Match Pi's native JSONC support: line comments and trailing commas only.
    const text = source.replace(/^\uFEFF/, '').replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, match => match[0] === '"' ? match : '')
      .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (match, tail) => tail ?? match)
    return JSON.parse(text)
  } catch { defect(location, 'invalid JSON') }
}
async function read(file, location, optional = false, privateFile = false) {
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink()) defect(location, 'expected regular file, not symlink')
    if (privateFile && process.platform !== 'win32' && (info.uid !== process.getuid() || (info.mode & 0o077))) {
      defect(location, 'secret file must be owned by the current user with mode 0600')
    }
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error.message?.startsWith('Model configuration:')) throw error
    if (optional && error.code === 'ENOENT') return undefined
    defect(location, 'cannot read regular configuration file')
  }
}
export function environment(source, location) {
  const result = Object.create(null)
  for (const [index, line] of source.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:'[^']*'|"[^"]*"|[^'"`\r\n]*?)\s*(?:#.*)?$/.exec(line)
    if (!match || Object.hasOwn(result, match[1])) defect(`${location}.line[${index + 1}]`, 'invalid or duplicate single-line dotenv entry')
    const parsed = parseEnv(line)
    if (!Object.hasOwn(parsed, match[1])) defect(location, 'invalid dotenv entry')
    result[match[1]] = parsed[match[1]]
  }
  return result
}
function mergeEnvironment(source, values, oldKeys, location) {
  environment(source, location)
  const owned = new Set([...oldKeys, ...Object.keys(values)])
  const lines = source.split(/\r?\n/).filter(line => !owned.has(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]))
  while (lines.at(-1) === '') lines.pop()
  for (const [key, value] of Object.entries(values)) {
    if (/[\r\n]/.test(value) || value.includes('\u0000') || (value.includes('"') && value.includes("'"))) defect(location, 'credential cannot be represented as single-line dotenv')
    lines.push(`${key}=${value.includes("'") ? `"${value}"` : `'${value}'`}`)
  }
  const output = `${lines.join('\n')}\n`
  const parsed = environment(output, location)
  if (Object.entries(values).some(([key, value]) => parsed[key] !== value)) defect(location, 'dotenv roundtrip failed')
  return output
}
function get(tree, path) { return path.reduce((value, key) => value != null && Object.hasOwn(value, key) ? value[key] : undefined, tree) }
function set(tree, path, value) {
  if (path.some(key => ['__proto__', 'prototype', 'constructor'].includes(key))) defect('native configuration', 'unsafe managed field path')
  let parent = tree
  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(parent, key)) parent[key] = Object.create(null)
    if (!object(parent[key])) defect('native configuration', 'managed path is not an object')
    parent = parent[key]
  }
  parent[path.at(-1)] = structuredClone(value)
}
function remove(tree, path) {
  const parent = get(tree, path.slice(0, -1))
  if (!object(parent)) return
  delete parent[path.at(-1)]
  if (empty(parent) && path.length > 1) remove(tree, path.slice(0, -1))
}
function projection(tree, assignments, oldPaths, location, conflicts) {
  const current = new Set(assignments.map(([path]) => JSON.stringify(path)))
  for (const path of oldPaths) if (!current.has(JSON.stringify(path))) remove(tree, path)
  const currentModels = new Set(assignments.filter(([path]) => path[0] === 'providers' && path[2] === 'models').map(([path]) => JSON.stringify(path.slice(0, 4))))
  for (const path of oldPaths) {
    if (path[0] !== 'providers' || path[2] !== 'models') continue
    const modelPath = path.slice(0, 4)
    if (!currentModels.has(JSON.stringify(modelPath)) && get(tree, modelPath) !== undefined) {
      defect(location, 'withdrawn model retains unmanaged fields; explicitly migrate those fields before retrying startup')
    }
  }
  for (const [path, value] of assignments) {
    const before = get(tree, path)
    if (before !== undefined && !isDeepStrictEqual(before, value)) conflicts.add(location)
    set(tree, path, value)
  }
  return assignments.map(([path]) => path)
}
function modelDictionary(models, location) {
  if (models === undefined) return {}
  if (!Array.isArray(models)) defect(location, 'models must be an array')
  const result = {}
  for (const model of models) {
    if (!object(model) || typeof model.id !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(model.id)
      || Object.hasOwn(result, model.id)) defect(location, 'invalid or duplicate native model')
    result[model.id] = model
  }
  return result
}
function normalizeProviders(tree, location) {
  tree.providers ??= {}
  if (!object(tree.providers)) defect(location, 'providers must be a dictionary')
  for (const provider of Object.values(tree.providers)) {
    if (!object(provider)) defect(location, 'provider must be an object')
    if (provider.models !== undefined) provider.models = modelDictionary(provider.models, location)
  }
}
function arrays(tree) {
  for (const provider of Object.values(tree.providers ?? {})) if (provider.models) provider.models = Object.values(provider.models)
}
function row(document, id, required = false, create = true) {
  const matches = []
  function visit(sequence) {
    if (!Array.isArray(sequence?.items)) defect('runtimes.dsh', 'expected native patch list')
    for (const item of sequence.items) {
      if (item?.get?.('id') === id) matches.push(item)
      const inserted = item?.get?.('insert', true)
      if (inserted) visit(inserted)
    }
  }
  visit(document.contents)
  if (matches.length > 1) defect('runtimes.dsh', 'ambiguous duplicate managed row')
  if (!matches.length) {
    if (required) defect('runtimes.dsh', 'adapter row with complete configuration required')
    if (!create) return undefined
    document.add(document.createNode({ id }))
    return document.contents.items.at(-1)
  }
  return matches[0]
}
function insertedRow(document, id) {
  const existing = row(document, id, false, false)
  if (existing && !document.contents.items.includes(existing)) return existing
  const entry = existing ?? document.createNode({ id })
  // Repair older generated update-only rows: updates cannot add native plugins.
  if (existing) document.contents.items.splice(document.contents.items.indexOf(existing), 1)
  const patch = document.createNode({ insert: [] })
  patch.get('insert', true).add(entry)
  document.add(patch)
  return entry
}
// Keep native YAML nodes (comments and !!js expressions) outside changed fields.
function syncNode(node, value, document) {
  if (isDeepStrictEqual(node?.toJSON(), value)) return node
  if (object(value) && isMap(node)) {
    for (const key of Object.keys(node.toJSON())) if (!Object.hasOwn(value, key)) node.delete(key)
    for (const [key, child] of Object.entries(value)) node.set(key, syncNode(node.get(key, true), child, document))
    return node
  }
  if (Array.isArray(value) && isSeq(node)) {
    const old = node.items
    node.items = value.map((child, index) => syncNode(object(child) && typeof child.id === 'string'
      ? old.find(item => isMap(item) && item.get('id') === child.id) : old[index], child, document))
    return node
  }
  return document.createNode(value)
}
function configOf(entry) {
  if (entry.has('disabled') && entry.get('disabled') !== false) defect('native.dsh', 'managed rows require a literal enabled state')
  const value = entry.get('config', true)?.toJSON() ?? {}
  if (!object(value)) defect('runtimes.dsh', 'managed row config must be an object')
  return value
}
/**
 * The native provider row, which is the whole native write.
 *
 * A model the registry declares is a capability override the live catalog already serves, so no
 * per-upstream credential reaches a harness: one shared inference key is the only secret written.
 * @param provider - the native provider name for this harness.
 * @param definition - the canonical provider definition.
 * @param harness - `pi` or `hermes`; dsh reaches the loopback through a registered adapter instead.
 * @param defaultModel - the qualified model id of the harness default.
 * @returns `[path, value]` pairs for the provider row, including Hermes' protocol companion.
 */
function providerRowFields(provider, definition, harness, defaultModel) {
  const fields = []
  const add = (path, value) => fields.push([path, value])
  const prefix = ['providers', harness === 'hermes' ? provider.slice('custom:'.length) : provider]
  const url = definition.baseUrl
  if (harness === 'pi') {
    for (const [key, value] of Object.entries({ baseUrl: url, api: definition.api, apiKey: `$${definition.apiKeyEnv}` })) add([...prefix, key], value)
    // Pi resolves --provider and its default only from models its own file declares, and drops a
    // row that declares none (measured: 'Unknown provider "pshermes"'). The catalog supplies the
    // rest once the extension refreshes, so the one native model is the default.
    add([...prefix, 'models', defaultModel], { id: defaultModel })
  } else {
    for (const [key, value] of Object.entries({ name: provider.slice('custom:'.length), api: url, base_url: url,
      transport: protocols[definition.api], api_mode: protocols[definition.api], key_env: definition.apiKeyEnv ?? '',
      api_key: '', enabled: true, discover_models: false })) add([...prefix, key], value)
    // One Hermes provider row speaks one protocol. The local provider serves Chat Completions
    // for API-key connections beside the Responses default, so it needs a second row.
    if (LOCAL.test(url) && protocols[definition.api] === protocols['openai-responses']) {
      const companion = provider.slice('custom:'.length) + CHAT_ROW
      for (const [key, value] of Object.entries({ name: companion, api: url, base_url: url,
        transport: protocols['openai-completions'], api_mode: protocols['openai-completions'],
        key_env: definition.apiKeyEnv ?? '', api_key: '', enabled: true, discover_models: false })) add(['providers', companion, key], value)
    }
  }
  return fields
}
function ownedPaths(value) {
  if (!Array.isArray(value) || value.some(path => !Array.isArray(path) || !path.length
    || path.some(key => typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key)))) defect('ownership', 'invalid managed-field manifest')
  return value
}

/** Read-only diagnostics; a missing key is reported by name, never supplied to a runtime. */
export async function inspectRegistry(directory) {
  try {
    const registry = canonicalRegistry(parseRegistry(await read(join(directory, 'models.yml'), 'registry')))
    const secrets = environment(await read(join(directory, '.env'), 'adjacent .env', true, true) ?? '', 'adjacent .env')
    const incomplete = []
    const entries = validateRegistry(registry, secrets, incomplete)
    const usesChatgpt = Object.values(entries).some(models => models.some(entry => entry.definition.auth === 'chatgpt'))
    return { registryValid: true, incomplete, usesChatgpt }
  } catch { return { registryValid: false } }
}

/** Every native file the projection owns, keyed by output name. */
function nativeTargets(registry, directory) {
  return {
    pi: join(registry.runtimes.pi.directory, 'models.json'),
    piSettings: join(registry.runtimes.pi.directory, 'settings.json'),
    piEnv: join(registry.runtimes.pi.directory, '.env'),
    hermes: join(registry.runtimes.hermes.directory, 'config.yaml'),
    hermesEnv: join(registry.runtimes.hermes.directory, '.env'),
    dsh: registry.runtimes.dsh.configFile,
    dshEnv: join(directory, 'generated', 'dsh.env'),
  }
}

/**
 * Which projected files each runtime serves, so a change is attributed by ownership rather than by
 * path: a valid registry may nest one runtime's directory inside another's.
 */
export const runtimeTargets = targets => ({ pi: [targets.pi, targets.piSettings, targets.piEnv],
  hermes: [targets.hermes, targets.hermesEnv], dsh: [targets.dsh, targets.dshEnv] })

/** Read and prepare every output before any write or service registration. */
export async function prepareModelConfiguration(requested) {
  const directory = resolve(requested)
  const registryFile = join(directory, 'models.yml')
  const registrySource = await read(registryFile, 'registry')
  const savedRegistry = parseRegistry(registrySource)
  // Only a SIWC connection ever minted a registration-qualified id, and canonicalizing the registry
  // erases that evidence, so the saved form is read first: a connection configured on the local
  // provider rather than declared here leaves this as the only sign the default is a plan offering.
  const legacyPlanDefaults = new Set(harnesses.filter(harness =>
    modelIdParts(savedRegistry?.defaults?.[harness])?.registration !== undefined))
  const registry = canonicalRegistry(savedRegistry)
  const secretSource = await read(join(directory, '.env'), 'adjacent .env', false, true)
  const secrets = environment(secretSource, 'adjacent .env')
  const entries = validateRegistry(registry, secrets)
  const targets = nativeTargets(registry, directory)
  for (const harness of harnesses) {
    const path = registry.runtimes[harness][harness === 'dsh' ? 'configFile' : 'directory']
    if (!isAbsolute(path)) defect(`runtimes.${harness}`, 'native locations must be absolute')
  }
  const targetPaths = Object.values(targets).map(file => resolve(file).toLowerCase())
  if (new Set(targetPaths).size !== targetPaths.length || targetPaths.includes(registryFile.toLowerCase())
    || targetPaths.includes(join(directory, '.env').toLowerCase())) defect('runtimes', 'native targets must be distinct from each other and canonical inputs')
  let previous = { targets: {}, paths: {}, envKeys: {} }
  const saved = await read(join(directory, ownershipName), 'ownership', true)
  if (saved !== undefined) {
    previous = json(saved, 'ownership')
    if (previous?.version !== 1 || !object(previous.targets) || !object(previous.paths) || !object(previous.envKeys)) defect('ownership', 'invalid manifest')
    if (!isDeepStrictEqual(previous.targets, targets)) defect('runtimes', 'native locations changed; explicit manual migration required')
  }
  const conflicts = new Set()
  const sources = {}
  for (const [key, file] of Object.entries(targets)) sources[key] = await read(file, `native.${key}`, key !== 'dsh', key.endsWith('Env'))
  const pi = json(sources.pi ?? '{}', 'native.pi')
  const piSettings = json(sources.piSettings ?? '{}', 'native.piSettings')
  const hermesDocument = yamlDocument(sources.hermes ?? '{}', 'native.hermes')
  const hermes = hermesDocument.toJS({ maxAliasCount: 0 })
  const dshDocument = yamlDocument(sources.dsh, 'native.dsh', true)
  const credentialRow = row(dshDocument, 'credentials', false, false)
  let credentialInput
  if (credentialRow?.get('disabled') !== true) {
    const credentialConfig = credentialRow ? configOf(credentialRow) : {}
    const file = credentialConfig.path ?? join(credentialConfig.dshHome ?? dirname(dirname(dirname(targets.dsh))), '.credentials.yaml')
    if (typeof file !== 'string' || !isAbsolute(file)) defect('native.dsh.credentials', 'explicit credential paths must be absolute')
    const before = await read(file, 'native.dsh.credentials', true, true)
    credentialInput = { file, before }
    if (before !== undefined) {
      const stored = yamlDocument(before, 'native.dsh.credentials').toJS({ maxAliasCount: 0 })
      if (!object(stored) || stored.version !== 1 || (stored.refs != null && !object(stored.refs))
        || (stored.records != null && !object(stored.records))) defect('native.dsh.credentials', 'invalid native credential store')
    }
  }
  const adapter = row(dshDocument, 'pshermes-hermes-adapter', true)
  const adapterConfig = configOf(adapter)
  // The loopback route is declared by the provider, not by any of its models: an install on the
  // local provider lists connections and lets the live catalog supply the rest.
  const localProvider = registry.providers[LOOPBACK_PROVIDER]
  // A declared capability override never names the loopback row itself: it is declared on the
  // upstream provider while the catalog serves it under its own id, so every entry travels and the
  // sender matches them by that id.
  const localEntries = entries.dsh
  let localDsh
  if (adapterConfig.localProviderDirectory !== undefined && localProvider !== undefined) {
    if (!LOCAL.test(localProvider.baseUrl)
      || typeof adapterConfig.localProviderDirectory !== 'string' || !isAbsolute(adapterConfig.localProviderDirectory)
      || adapter.getIn(['config', 'localProviderDirectory'], true)?.tag) {
      defect('native.dsh', 'the local pshermes route requires its own loopback provider and a literal absolute localProviderDirectory')
    }
    // The projected rows are a Responses row plus a Chat Completions companion, and every route is
    // chosen between those two. A loopback row that speaks Chat Completions itself has no companion,
    // so a Chat-only model would be routed to a provider that was never written.
    if (localProvider.api !== 'openai-responses') {
      defect('providers.pshermes.api', 'the loopback row must speak openai-responses: Chat Completions is served by its pshermes-chat companion, '
        + 'so declare providers.pshermes = { baseUrl: "http://127.0.0.1:<port>/v1", api: "openai-responses", apiKeyEnv: "LOCAL_INFERENCE" }')
    }
    localDsh = { directory: adapterConfig.localProviderDirectory, entries: localEntries, inferenceKey: secrets[localProvider.apiKeyEnv] }
    // A loopback install serves every model through its one row, under the catalog's offering id.
    // A declaration adds capabilities and efforts only, so its upstream identity must not reach a
    // catalog, a picker or a route: each of them would offer a model nothing here can run.
    for (const harness of harnesses) entries[harness] = entries[harness].map(entry => ({
      ...entry, model: entry.id, provider: localNativeProvider(harness) }))
    localDsh.entries = entries.dsh
  }
  // A harness is served by one loopback provider row, so an install without that row has nothing to
  // project: every harness would keep a default naming a provider that was never written. The old
  // per-model distribution is retired (ADR-0147), so this is a migration, not a fallback.
  if (localDsh === undefined) {
    defect('native.dsh', 'this install must declare the pshermes loopback provider: add to models.yml '
      + `providers.pshermes = { baseUrl: "http://127.0.0.1:<port>/v1", api: "openai-responses", apiKeyEnv: "LOCAL_INFERENCE" } `
      + `and set config.localProviderDirectory on the pshermes-hermes-adapter row to ${directory}; upstream connections `
      + 'move to the provider configuration, and per-model entries become optional capability overrides')
  }
  const providerRow = row(dshDocument, 'llm-pi-ai')
  const dsh = configOf(providerRow)
  if (![pi, piSettings, hermes].every(object)) defect('native', 'native configuration roots must be objects')
  const authSource = await read(join(registry.runtimes.pi.directory, 'auth.json'), 'native.pi.auth', true, true)
  if (authSource !== undefined) {
    const auth = json(authSource, 'native.pi.auth')
    if (!object(auth) || entries.pi.some(entry => Object.hasOwn(auth, entry.provider))) {
      defect('native.pi.auth', 'stored credentials override models.json; explicitly migrate/logout managed provider entries before startup')
    }
  }
  normalizeProviders(pi, 'native.pi')
  normalizeProviders(dsh, 'native.dsh')
  // Hermes reads only HERMES_HOME/skills, so a skill that lives in the shared root Pi and dsh
  // already read is invisible to Hermes' own `/name` resolution. Declaring the root keeps skill
  // expansion native: Hermes finds the skill and pshermes sends no block of its own.
  if (hermes.skills !== undefined && !object(hermes.skills)) defect('native.hermes', 'skills must be a mapping')
  const externalDirs = hermes.skills?.external_dirs
  if (externalDirs !== undefined && !Array.isArray(externalDirs)) defect('native.hermes', 'skills.external_dirs must be a list')
  hermes.skills = { ...hermes.skills,
    external_dirs: [SHARED_SKILL_ROOT, ...(externalDirs ?? []).filter(dir => dir !== SHARED_SKILL_ROOT)] }
  if (hermes.custom_providers !== undefined && !Array.isArray(hermes.custom_providers)) defect('native.hermes', 'custom_providers must be a list')
  // Hermes prefers legacy custom_providers over providers: do not leave a shadow route.
  const managedHermesProviders = new Set(localDsh === undefined ? [] : [LOOPBACK_PROVIDER, LOOPBACK_PROVIDER + CHAT_ROW])
  if (hermes.custom_providers?.some(provider => [provider?.name, provider?.provider_key].some(name => typeof name === 'string' && managedHermesProviders.has(name.trim().toLowerCase())))) defect('native.hermes', 'migrate colliding legacy custom_providers entries to providers before startup')
  const paths = {}
  for (const [harness, tree] of [['pi', pi], ['hermes', hermes], ['dsh', dsh]]) {
    // Pi and Hermes cannot register a runtime adapter from the Host, so the loopback row is their
    // one native write. dsh needs none: registerLocalSender registers the adapter instead, which is
    // why the cutover withdraws the previously projected pshermes row rather than rewriting it.
    const generated = harness === 'dsh' || localDsh === undefined ? []
      : providerRowFields(localNativeProvider(harness), localProvider, harness, registry.defaults[harness])
    paths[harness] = projection(tree, generated, ownedPaths(previous.paths[harness] ?? []), `native.${harness}`, conflicts)
  }
  if (localDsh) {
    if (dsh.providers?.pshermes !== undefined) defect('native.dsh', 'pshermes retains unmanaged stock provider fields; migrate them before the cutover')
    dsh.providers ??= {}
  }
  // The default is a model name the local provider's catalog serves through its one provider row.
  // A declared entry contributes only what the catalog cannot: capabilities and effort levels.
  const defaults = Object.fromEntries(harnesses.map(harness => {
    const declared = entries[harness].find(entry => entry.id === registry.defaults[harness])
    if (localDsh === undefined) {
      if (declared === undefined) defect(`defaults.${harness}`, 'default must reference a declared model')
      return [harness, declared]
    }
    // dsh publishes an API-key offering under its connection-scoped collection, while a managed
    // ChatGPT offering stays in the one pshermes collection its registration scopes; Pi and Hermes
    // read the single hook pshermes projects for them.
    // The plan provider follows the connection's authentication, never the id's shape: a stable id
    // cannot state it, and an undeclared default has no declaration to ask. A registration-qualified
    // id is the one exception, because only a SIWC connection minted one and its connection may be
    // configured on the local provider rather than named here.
    const parts = modelIdParts(registry.defaults[harness])
    const planDefault = declared?.definition?.auth === 'chatgpt'
      || registry.providers[parts?.connection]?.auth === 'chatgpt'
      || (legacyPlanDefaults.has(harness) && registry.providers[parts?.connection] === undefined)
    const dshProvider = planDefault
      ? localNativeProvider('dsh') : catalogProvider(registry.defaults.dsh)
    return [harness, { provider: harness === 'dsh' ? dshProvider : localNativeProvider(harness),
      model: registry.defaults[harness],
      // The harness talks to the loopback, never to the upstream the model was declared on: only the
      // capabilities and effort levels come from the declaration.
      definition: localProvider, capabilities: declared?.capabilities, reasoning: declared?.reasoning }]
  }))
  // Hermes cannot offer an effort it cannot name, so an undeclared default keeps the native level.
  const piEffort = defaults.pi.reasoning === undefined ? undefined
    : Object.keys(defaults.pi.reasoning).find(level => defaults.pi.reasoning[level] !== null) ?? 'off'
  paths.piSettings = projection(piSettings, [[['defaultProvider'], defaults.pi.provider], [['defaultModel'], defaults.pi.model],
    ...(piEffort === undefined ? [] : [[['defaultThinkingLevel'], piEffort]])], ownedPaths(previous.paths.piSettings ?? []), 'native.piSettings', conflicts)
  // A loopback default names no declared capability, so its window stays whatever the harness had.
  const hermesDefault = defaults.hermes
  paths.hermesDefault = projection(hermes, [[['model', 'provider'], hermesDefault.provider], [['model', 'default'], hermesDefault.model],
    [['model', 'base_url'], hermesDefault.definition.baseUrl], [['model', 'api_mode'], protocols[hermesDefault.definition.api]],
    ...(hermesDefault.capabilities === undefined ? [] : [[['model', 'context_length'], hermesDefault.capabilities.contextWindow]]),
    [['model', 'api_key'], ''], [['model', 'key_env'], hermesDefault.definition.apiKeyEnv ?? '']],
    ownedPaths(previous.paths.hermesDefault ?? []), 'native.hermes.default', conflicts)
  const defaultRow = row(dshDocument, 'agent-default-model')
  const defaultConfig = configOf(defaultRow)
  defaultConfig.provider = defaults.dsh.provider
  defaultConfig.model = defaults.dsh.model
  delete defaultConfig.reasoningEffort
  defaultRow.set('config', syncNode(defaultRow.get('config', true), defaultConfig, dshDocument))
  defaultRow.setIn(['config', 'provider'], dshDocument.createNode(defaults.dsh.provider))
  defaultRow.setIn(['config', 'model'], dshDocument.createNode(defaults.dsh.model))
  const isolation = defaultRow.get('isolate', true)?.toJSON() ?? {}
  if (!object(isolation)) defect('native.dsh', 'agent default isolation must be an object')
  defaultRow.set('isolate', { ...isolation, agentDefaultModel: 'pshermesManagedDefault' })
  const nativeDefaultBridge = insertedRow(dshDocument, 'pshermes-managed-default-bridge')
  nativeDefaultBridge.set('name', dshDocument.createNode('@pshermes/hermes-adapter/managed-default-bridge'))
  nativeDefaultBridge.set('isolate', { agentDefaultModel: 'pshermesManagedDefault' })
  const bridge = insertedRow(dshDocument, 'pshermes-managed-default')
  bridge.set('name', dshDocument.createNode('@pshermes/hermes-adapter/managed-default'))
  configOf(bridge); configOf(nativeDefaultBridge)
  adapter.set('config', syncNode(adapter.get('config', true), { ...adapterConfig, modelRegistryDir: directory }, dshDocument))
  adapter.setIn(['config', 'modelRegistryDir'], dshDocument.createNode(directory))
  arrays(pi)
  arrays(dsh)
  providerRow.set('config', syncNode(providerRow.get('config', true), dsh, dshDocument))
  // Set only changed Hermes keys to retain comments and unrelated native nodes.
  const changedHermesKeys = new Set([...Object.keys(hermes), ...Object.keys(hermesDocument.toJS() ?? {})])
  for (const key of changedHermesKeys) {
    if (hermes[key] === undefined) hermesDocument.delete(key)
    else hermesDocument.set(key, syncNode(hermesDocument.get(key, true), hermes[key], hermesDocument))
  }
  const contents = { pi: `${JSON.stringify(pi, null, 2)}\n`, piSettings: `${JSON.stringify(piSettings, null, 2)}\n`,
    hermes: hermesDocument.toString(), dsh: dshDocument.toString() }
  // Parse the emitted native syntax, not only the canonical input.
  json(contents.pi, 'generated.pi'); json(contents.piSettings, 'generated.piSettings')
  yamlDocument(contents.hermes, 'generated.hermes'); yamlDocument(contents.dsh, 'generated.dsh', true)
  const environments = {}
  const envKeys = {}
  // One inference key for every harness, carried by the provider row rather than by any model:
  // the loopback holds every upstream credential, so nothing else is written into a harness env.
  const localKeyEnv = localDsh === undefined ? [] : [[localProvider.apiKeyEnv, secrets[localProvider.apiKeyEnv]]]
  for (const harness of harnesses) {
    environments[harness] = Object.fromEntries(localKeyEnv)
    const oldKeys = previous.envKeys[harness] ?? []
    if (!Array.isArray(oldKeys) || oldKeys.some(key => !envKey(key))) defect('ownership', 'invalid environment ownership')
    envKeys[harness] = Object.keys(environments[harness])
    const nativeEnvironment = environment(sources[`${harness}Env`] ?? '', `native.${harness}.env`)
    if (Object.entries(environments[harness]).some(([key, value]) => nativeEnvironment[key] !== undefined && nativeEnvironment[key] !== value)) conflicts.add(`native.${harness}.env`)
    contents[`${harness}Env`] = mergeEnvironment(sources[`${harness}Env`] ?? '', environments[harness], oldKeys, `native.${harness}.env`)
  }
  const writes = Object.entries(contents).map(([key, content]) => ({ file: targets[key], content, before: sources[key] }))
  writes.push({ file: join(directory, ownershipName), content: `${JSON.stringify({ version: 1, targets, paths, envKeys }, null, 2)}\n`, before: saved })
  return { registry, entries, environments, writes, targets, localDsh, conflicts: [...conflicts], directory,
    inputs: [{ file: registryFile, before: registrySource }, { file: join(directory, '.env'), before: secretSource },
      { file: join(registry.runtimes.pi.directory, 'auth.json'), before: authSource }, ...(credentialInput ? [credentialInput] : [])],
  }
}

/** Stopped-runtime publication only; no restart, rollback, generation or Active claim. */
export async function publishModelConfiguration(plan) {
  const staged = []
  try {
    for (const { file, before } of [...plan.inputs, ...plan.writes]) {
      if (await read(file, 'publication input', true) !== before) defect('publication', 'configuration changed after preflight; run startup again')
    }
    for (const output of plan.writes) {
      const parent = dirname(output.file)
      await mkdir(parent, { recursive: true, mode: 0o700 })
      if (await realpath(parent) !== resolve(parent)) defect('publication', 'symlinked target directory is not supported')
      staged.push({ file: await stagePrivateFile(output.file, output.content), target: output.file })
    }
    for (const { file, target } of staged) await rename(file, target)
  } catch {
    defect('publication', 'could not publish all native files; Host not started; inspect targets and repair manually before explicit retry (no fallback)')
  } finally {
    await Promise.all(staged.map(({ file }) => rm(file, { force: true })))
  }
}
