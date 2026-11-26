import { readFile, lstat, mkdir, rename, rm, realpath } from 'node:fs/promises'
import { isAbsolute, join, dirname, resolve } from 'node:path'
import { parseEnv, isDeepStrictEqual } from 'node:util'
import { parseDocument, isMap, isSeq } from 'yaml'
import { stagePrivateFile } from './private-file.js'
import { CHAT_ROW, LOCAL, LOOPBACK_PROVIDER, defect, envKey, harnesses, protocols, thinkingLevels, validateRegistry } from './model-registry.js'
import { dshAccessReference } from './dsh-auth.js'
import { prepareHermesAuthentication } from './hermes-auth-configuration.js'

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const empty = value => object(value) && Object.keys(value).length === 0
const stockDsh = (entries, local) => local ? entries.filter(entry => entry.provider !== 'pshermes') : entries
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
    if (/[\r\n\x00]/.test(value) || (value.includes('"') && value.includes("'"))) defect(location, 'credential cannot be represented as single-line dotenv')
    lines.push(`${key}=${value.includes("'") ? '"' + value + '"' : "'" + value + "'"}`)
  }
  const output = lines.join('\n') + '\n'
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
 * The provider row alone, with no model rows.
 *
 * Split out of {@link assignments} because the local provider's row is written once and its
 * models arrive from the live catalog: an install may declare that row with no models at all.
 * @param provider - the native provider name for this harness.
 * @param definition - the canonical provider definition.
 * @param harness - `pi`, `hermes` or `dsh`.
 * @param options.keyCommand - the already-resolved Hermes credential-helper invocation.
 * @returns `[path, value]` pairs for the provider row, including Hermes' protocol companion.
 */
function providerRowFields(provider, definition, harness, options = {}) {
  const fields = []
  const add = (path, value) => fields.push([path, value])
  const prefix = ['providers', harness === 'hermes' ? provider.slice('custom:'.length) : provider]
  const url = definition.baseUrl
  if (harness === 'pi') {
    for (const [key, value] of Object.entries({ baseUrl: url, api: definition.api, apiKey: definition.auth === 'chatgpt' ? undefined : '$' + definition.apiKeyEnv })) add([...prefix, key], value)
  } else if (harness === 'hermes') {
    // A managed ChatGPT entry mints its token per invocation through the credential helper;
    // a named key_cmd is the documented way to do that, so no provider plugin is needed.
    const keyCommand = definition.auth === 'chatgpt' ? options.keyCommand ?? '' : ''
    for (const [key, value] of Object.entries({ name: provider.slice('custom:'.length), api: url, base_url: url, transport: protocols[definition.api], api_mode: protocols[definition.api], key_env: definition.apiKeyEnv ?? '', api_key: '', key_cmd: keyCommand, enabled: true, discover_models: false })) add([...prefix, key], value)
    // One Hermes provider row speaks one protocol. The local provider serves Chat Completions
    // for API-key connections beside the Responses default, so it needs a second row.
    if (LOCAL.test(url) && protocols[definition.api] === protocols['openai-responses']) {
      const companion = [provider.slice('custom:'.length) + CHAT_ROW]
      for (const [key, value] of Object.entries({ name: companion[0], api: url, base_url: url, transport: protocols['openai-completions'], api_mode: protocols['openai-completions'], key_env: definition.apiKeyEnv ?? '', api_key: '', key_cmd: '', enabled: true, discover_models: false })) add([...['providers', ...companion, key]], value)
    }
  } else {
    for (const [key, value] of Object.entries({ baseURL: url, api: definition.api,
      apiKeyEnv: definition.auth === 'chatgpt' ? dshAccessReference : definition.apiKeyEnv })) add([...prefix, key], value)
    if (definition.auth === 'chatgpt') add([...prefix, 'retryPolicy'], { mode: 'normal', maxRetries: 0 })
  }
  return fields
}
function assignments(entries, harness, options = {}) {
  const fields = []
  const add = (path, value) => fields.push([path, value])
  for (const entry of entries) {
    const { provider, model, definition, capabilities, reasoning } = entry
    for (const field of providerRowFields(provider, definition, harness,
      { keyCommand: options.keyCommand?.(entry) })) add(...field)
    const prefix = ['providers', harness === 'hermes' ? provider.slice('custom:'.length) : provider]
    const modelPrefix = [...prefix, 'models', model]
    const modelFields = harness === 'hermes'
      ? { name: entry.name, context_length: capabilities.contextWindow }
      : { id: model, name: entry.name, input: capabilities.input, contextWindow: capabilities.contextWindow, maxTokens: capabilities.maxTokens,
        ...(harness === 'pi' ? { api: definition.api, baseUrl: definition.baseUrl } : {}) }
    for (const [key, value] of Object.entries(modelFields)) add([...modelPrefix, key], value)
    if (harness === 'pi') {
      add([...modelPrefix, 'reasoning'], Object.values(reasoning).some(value => value !== null))
      add([...modelPrefix, 'thinkingLevelMap'], Object.fromEntries(thinkingLevels.map(level => [level, reasoning[level] ?? null])))
    } else if (harness === 'dsh') add([...modelPrefix, 'reasoningEfforts'], Object.values(reasoning).some(value => value !== null) ? reasoning : false)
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
    const registry = parseRegistry(await read(join(directory, 'models.yml'), 'registry'))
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

const dshPlanWrite = plan => plan.writes.find(candidate => candidate.file === plan.targets.dsh)
const rowWithConfig = (document, id) => {
  const found = row(document, id, false, false)
  return found?.get('config', true) === undefined ? undefined : found
}
// A namespace is absent when the row has no config node or that config has no such key; a model or
// provider named toString must not be confused with an absent one.
const rowHasConfigKey = (document, id, key) => {
  const config = rowWithConfig(document, id)?.get('config', true)
  return isMap(config) && config.get(key, true) !== undefined
}

/**
 * The plan's managed provider fields for dsh, in entries order, with `models` in the array form dsh
 * reads. Composing from assignments rather than the projected bytes is what keeps an owner's extra
 * field inside a managed provider out of the namespace a live Apply writes back.
 */
function managedDshProviders(entries) {
  const tree = { providers: {} }
  for (const [path, value] of assignments(entries, 'dsh')) {
    let parent = tree
    for (const key of path.slice(0, -1)) {
      // Own keys only: a nested key such as `toString` must create a field, never reach a prototype.
      if (!Object.hasOwn(parent, key)) parent[key] = {}
      parent = parent[key]
    }
    parent[path.at(-1)] = structuredClone(value)
  }
  arrays(tree)
  return tree.providers
}

/**
 * The volatile dsh namespaces the settings seam can carry. Only managed providers are returned: the
 * central registry is the authority, so a live Apply replaces the namespace instead of adopting
 * whatever the owner hand-added to the profile. A namespace the plan does not project at all is
 * undefined rather than a defect, so the caller can fall back.
 */
export function dshSettingsSections(fresh) {
  const write = dshPlanWrite(fresh)
  if (write === undefined) return { providers: undefined, default: undefined }
  const document = yamlDocument(write.content, 'native.dsh', true)
  const defaultRow = rowWithConfig(document, 'agent-default-model')
  const { provider, model } = defaultRow === undefined ? {} : configOf(defaultRow)
  return {
    providers: rowHasConfigKey(document, 'llm-pi-ai', 'providers') ? managedDshProviders(stockDsh(fresh.entries.dsh, fresh.localDsh)) : undefined,
    default: typeof provider === 'string' && typeof model === 'string' ? { provider, model } : undefined,
  }
}

// YAML tags are part of the row: a !!js expression and its literal text are not the same row.
function comparableNode(node) {
  if (isSeq(node)) return ['seq', node.tag ?? null, node.items.map(comparableNode)]
  if (isMap(node)) {
    const pairs = node.items.map(pair => [comparableNode(pair.key), comparableNode(pair.value)])
    // Key order is not a row difference; dsh's own serialization may reorder it.
    return ['map', node.tag ?? null, pairs.sort(([left], [right]) => {
      const a = JSON.stringify(left), b = JSON.stringify(right)
      return a === b ? 0 : a < b ? -1 : 1
    })]
  }
  return ['scalar', node?.tag ?? null, node?.toJSON?.() ?? null]
}

/** Every dsh row except the two volatile namespaces, so only row-level edits remain comparable. */
function withoutVolatileDshNamespaces(document) {
  const strip = value => {
    if (!isSeq(value)) return value
    for (const entry of value.items) {
      if (isMap(entry) && entry.get('id') === 'llm-pi-ai') {
        const config = entry.get('config', true)
        if (isMap(config)) config.delete('providers')
      } else if (isMap(entry) && entry.get('id') === 'agent-default-model') entry.delete('config')
      const inserted = entry?.get?.('insert', true)
      if (inserted !== undefined) strip(inserted)
    }
    return value
  }
  return strip(document.contents)
}

/** Whether the plan's dsh write has a difference a volatile settings replacement cannot express. */
export function hasNonVolatileDshDrift(fresh) {
  const write = dshPlanWrite(fresh)
  if (write === undefined || write.content === write.before) return false
  if (write.before === undefined) return true
  const rows = source => comparableNode(withoutVolatileDshNamespaces(yamlDocument(source, 'native.dsh', true)))
  return !isDeepStrictEqual(rows(write.before), rows(write.content))
}

/** Read and prepare every output before any write or service registration. */
export async function prepareModelConfiguration(directory) {
  directory = resolve(directory)
  const registryFile = join(directory, 'models.yml')
  const registrySource = await read(registryFile, 'registry')
  const registry = parseRegistry(registrySource)
  const secretSource = await read(join(directory, '.env'), 'adjacent .env', false, true)
  const secrets = environment(secretSource, 'adjacent .env')
  const entries = validateRegistry(registry, secrets)
  const hermesAuthentication = prepareHermesAuthentication(directory)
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
      if (entries.dsh.some(entry => Object.hasOwn(stored.refs ?? {}, entry.definition.auth === 'chatgpt' ? dshAccessReference : entry.definition.apiKeyEnv)
        || Object.hasOwn(stored.records ?? {}, `llm-pi-ai/${entry.provider}`))) {
        defect('native.dsh.credentials', 'stored references/records override launch credentials; explicitly migrate managed entries before startup')
      }
    }
  }
  const adapter = row(dshDocument, 'pshermes-hermes-adapter', true)
  const adapterConfig = configOf(adapter)
  // The loopback route is declared by the provider, not by any of its models: an install on the
  // local provider lists connections and lets the live catalog supply the rest.
  const localProvider = Object.hasOwn(registry.providers, LOOPBACK_PROVIDER)
    && registry.providers[LOOPBACK_PROVIDER].enabled !== false ? registry.providers[LOOPBACK_PROVIDER] : undefined
  const localEntries = entries.dsh.filter(entry => entry.provider === LOOPBACK_PROVIDER)
  let localDsh
  if (adapterConfig.localProviderDirectory !== undefined && localProvider !== undefined) {
    if (!LOCAL.test(localProvider.baseUrl)
      || typeof adapterConfig.localProviderDirectory !== 'string' || !isAbsolute(adapterConfig.localProviderDirectory)
      || adapter.getIn(['config', 'localProviderDirectory'], true)?.tag) {
      defect('native.dsh', 'the local pshermes route requires its own loopback provider and a literal absolute localProviderDirectory')
    }
    localDsh = { directory: adapterConfig.localProviderDirectory, entries: localEntries, inferenceKey: secrets[localProvider.apiKeyEnv] }
  }
  const stockEntries = stockDsh(entries.dsh, localDsh)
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
  const nativeHermesEntries = entries.hermes
  const managedHermesProviders = new Set(nativeHermesEntries.flatMap(entry => {
    const name = entry.provider.slice('custom:'.length)
    return LOCAL.test(entry.definition?.baseUrl ?? '') && protocols[entry.definition?.api] === protocols['openai-responses']
      ? [name, name + CHAT_ROW] : [name]
  }))
  if (hermes.custom_providers?.some(provider => [provider?.name, provider?.provider_key].some(name => typeof name === 'string' && managedHermesProviders.has(name.trim().toLowerCase())))) defect('native.hermes', 'migrate colliding legacy custom_providers entries to providers before startup')
  const paths = {}
  for (const [harness, tree] of [['pi', pi], ['hermes', hermes], ['dsh', dsh]]) {
    const nativeEntries = harness === 'dsh' ? stockEntries : entries[harness]
    const generated = assignments(nativeEntries, harness, harness === 'hermes'
      ? { keyCommand: entry => hermesAuthentication?.keyCommandFor(entry) } : {})
    // Pi and Hermes cannot register a runtime adapter from the Host, so the loopback row is their
    // one native write. dsh needs none: registerLocalSender registers the adapter instead, which is
    // why the cutover withdraws the previously projected pshermes row rather than rewriting it.
    if (harness !== 'dsh' && localDsh && !nativeEntries.some(entry => entry.provider === localNativeProvider(harness))) {
      for (const field of providerRowFields(localNativeProvider(harness), localProvider, harness)) generated.push(field)
    }
    for (const entry of nativeEntries) {
      const provider = tree.providers?.[harness === 'hermes' ? entry.provider.slice('custom:'.length) : entry.provider]
      const model = provider?.models?.[entry.model]
      for (const source of [provider, model, provider?.modelOverrides?.[entry.model]]) {
        const headers = source?.headers ?? source?.extra_headers
        if (object(headers) && Object.keys(headers).some(key => ['authorization', 'x-api-key', 'api-key'].includes(key.toLowerCase()))) {
          defect(`native.${harness}`, 'authentication headers shadow canonical credentials; migrate managed auth headers before startup')
        }
      }
    }
    if (harness !== 'hermes') for (const [path] of generated.filter(([path]) => path[2] === 'models')) {
      const override = [...path]; override[2] = 'modelOverrides'
      if (get(tree, override) !== undefined) { remove(tree, override); conflicts.add(`native.${harness}`) }
    }
    paths[harness] = projection(tree, generated, ownedPaths(previous.paths[harness] ?? []), `native.${harness}`, conflicts)
  }
  if (localDsh) {
    if (dsh.providers?.pshermes !== undefined) defect('native.dsh', 'pshermes retains unmanaged stock provider fields; migrate them before the cutover')
    dsh.providers ??= {}
  }
  // A default is either a declared entry or, when the harness declares no models at all, a model
  // name the local provider's catalog serves through its single provider row.
  const localDefault = harness => localProvider === undefined ? undefined
    : { provider: localNativeProvider(harness), model: registry.defaults[harness], definition: localProvider }
  const defaults = Object.fromEntries(harnesses.map(harness => [harness,
    entries[harness].find(entry => entry.id === registry.defaults[harness]) ?? localDefault(harness)]))
  // Hermes cannot offer an effort it cannot name, so an undeclared default keeps the native level.
  const piEffort = defaults.pi.reasoning === undefined ? undefined
    : Object.keys(defaults.pi.reasoning).find(level => defaults.pi.reasoning[level] !== null) ?? 'off'
  paths.piSettings = projection(piSettings, [[['defaultProvider'], defaults.pi.provider], [['defaultModel'], defaults.pi.model],
    ...(piEffort === undefined ? [] : [[['defaultThinkingLevel'], piEffort]])], ownedPaths(previous.paths.piSettings ?? []), 'native.piSettings', conflicts)
  // A loopback default names no declared capability, so its window stays whatever the harness had.
  const hermesDefault = defaults.hermes
  paths.hermesDefault = hermesDefault.definition.auth === 'chatgpt' ? ownedPaths(previous.paths.hermesDefault ?? [])
    : projection(hermes, [[['model', 'provider'], hermesDefault.provider], [['model', 'default'], hermesDefault.model],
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
  // Managed values must be literals, even when an old !!js node has equal text.
  for (const [path, value] of assignments(stockEntries, 'dsh')) {
    const nativePath = path[2] === 'models'
      ? [...path.slice(0, 3), dsh.providers[path[1]].models.findIndex(model => model.id === path[3]), path[4]] : path
    providerRow.setIn(['config', ...nativePath], dshDocument.createNode(value))
  }
  // Set only changed Hermes keys to retain comments and unrelated native nodes.
  const changedHermesKeys = new Set([...Object.keys(hermes), ...Object.keys(hermesDocument.toJS() ?? {})])
  for (const key of changedHermesKeys) {
    if (hermes[key] === undefined) hermesDocument.delete(key)
    else hermesDocument.set(key, syncNode(hermesDocument.get(key, true), hermes[key], hermesDocument))
  }
  const contents = { pi: JSON.stringify(pi, null, 2) + '\n', piSettings: JSON.stringify(piSettings, null, 2) + '\n',
    hermes: hermesDocument.toString(), dsh: dshDocument.toString() }
  // Parse the emitted native syntax, not only the canonical input.
  json(contents.pi, 'generated.pi'); json(contents.piSettings, 'generated.piSettings')
  yamlDocument(contents.hermes, 'generated.hermes'); yamlDocument(contents.dsh, 'generated.dsh', true)
  const environments = {}
  const envKeys = {}
  // One inference key for every harness, carried by the provider row rather than by any model:
  // an install on the local provider declares no models and still needs this key served.
  const localKeyEnv = localDsh === undefined ? [] : [[localProvider.apiKeyEnv, secrets[localProvider.apiKeyEnv]]]
  for (const harness of harnesses) {
    environments[harness] = Object.fromEntries([
      ...entries[harness].filter(entry => entry.definition.apiKeyEnv !== undefined).map(entry => [entry.definition.apiKeyEnv, secrets[entry.definition.apiKeyEnv]]),
      ...localKeyEnv,
    ])
    const oldKeys = previous.envKeys[harness] ?? []
    if (!Array.isArray(oldKeys) || oldKeys.some(key => !envKey(key))) defect('ownership', 'invalid environment ownership')
    envKeys[harness] = Object.keys(environments[harness])
    const nativeEnvironment = environment(sources[harness + 'Env'] ?? '', `native.${harness}.env`)
    if (Object.entries(environments[harness]).some(([key, value]) => nativeEnvironment[key] !== undefined && nativeEnvironment[key] !== value)) conflicts.add(`native.${harness}.env`)
    contents[harness + 'Env'] = mergeEnvironment(sources[harness + 'Env'] ?? '', environments[harness], oldKeys, `native.${harness}.env`)
  }
  const writes = Object.entries(contents).map(([key, content]) => ({ file: targets[key], content, before: sources[key] }))
  writes.push({ file: join(directory, ownershipName), content: JSON.stringify({ version: 1, targets, paths, envKeys }, null, 2) + '\n', before: saved })
  return { registry, entries, environments, writes, targets, localDsh, hermesAuthentication, conflicts: [...conflicts], directory,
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
