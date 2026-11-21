import { randomUUID } from 'node:crypto'
import { lstat, open, readFile, realpath, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { isDeepStrictEqual, promisify } from 'node:util'
import { environment, parseRegistryDocument, validateRegistryDraft } from './model-configuration.js'
import { defect, envKey, harnesses } from './model-registry.js'
import { readPending, setPending } from './pending-holds.js'

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const missing = value => typeof value !== 'string' || !value.trim()
const failure = (error, location) => ({ ok: false, error: error.message?.startsWith('Model configuration: ')
  ? error.message : `Model configuration: ${location}: could not update configuration` })

async function read(directory, name, optional = false) {
  try {
    const file = join(directory, name)
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink()) defect(name, 'expected regular file, not symlink')
    return await readFile(file, 'utf8')
  } catch (error) {
    if (optional && error.code === 'ENOENT') return ''
    defect(name, 'cannot read regular configuration file')
  }
}

function validateDashboardDraft(registry, secrets) {
  const draft = structuredClone(registry)
  const available = Object.assign(Object.create(null), secrets)
  // Q51 permits incomplete YAML-first registrations; startup validation must still reject them.
  for (const provider of Object.values(draft?.providers ?? {})) {
    if (provider?.enabled !== false && envKey(provider?.apiKeyEnv) && missing(available[provider.apiKeyEnv])) {
      available[provider.apiKeyEnv] = 'dashboard-missing-credential'
    }
  }
  return validateRegistryDraft(draft, available)
}

export async function atomicWrite(directory, name, content) {
  if (await realpath(directory) !== resolve(directory)) defect(name, 'symlinked target directory is not supported')
  const file = join(directory, `.pshermes-${randomUUID()}.tmp`)
  const handle = await open(file, 'wx', 0o600)
  try {
    try {
      if (process.platform === 'win32') {
        const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
        const { stdout } = await promisify(execFile)(join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { windowsHide: true })
        const sid = stdout.match(/S-1-[0-9-]+/)?.[0]
        if (!sid) defect(name, 'cannot resolve current Windows user')
        await promisify(execFile)(join(system32, 'icacls.exe'), [file, '/inheritance:r', '/grant:r', `*${sid}:(F)`], { windowsHide: true })
      }
      await handle.writeFile(content, 'utf8')
      await handle.sync()
    } finally { await handle.close() }
    await rename(file, join(directory, name))
  } finally { await rm(file, { force: true }) }
}

function validateProviderSecret(secretEnv, value) {
  if (!envKey(secretEnv) || missing(value) || /[\r\n]/.test(value) || value.includes('\0')
    || (value.includes('"') && value.includes("'"))) defect('secret', 'expected a nonempty single-line dotenv credential')
}

async function storeProviderSecret(directory, secretEnv, value) {
  const source = await read(directory, '.env', true)
  environment(source, 'adjacent .env')
  const lines = source.split(/\r?\n/).filter(line => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1] !== secretEnv)
  while (lines.at(-1) === '') lines.pop()
  const quote = value.includes("'") ? '"' : "'"
  lines.push(`${secretEnv}=${quote}${value}${quote}`)
  const output = `${lines.join('\n')}\n`
  if (environment(output, 'adjacent .env')[secretEnv] !== value) defect('secret', 'dotenv roundtrip failed')
  await atomicWrite(directory, '.env', output)
}

async function raiseCredentialHolds(directory, entries, affectedKeys, addedProviderId) {
  for (const [harness, models] of Object.entries(entries)) {
    if (models.some(entry => affectedKeys.includes(entry.definition.apiKeyEnv)
      || entry.providerId === addedProviderId)) await setPending(directory, harness, 'credential')
  }
}

export async function addProvider(directory, provider) {
  let id, definition, secret, hasSecret, entries
  try {
    if (!record(provider)) defect('provider', 'expected provider definition')
    ;({ id, secret, ...definition } = provider)
    hasSecret = Object.hasOwn(provider, 'secret')
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(id)
      || ['__proto__', 'prototype', 'constructor'].includes(id)) defect('provider', 'provider IDs must be lowercase names')
    if (definition.auth === 'api-key') defect('provider', 'omit auth for API-key providers and set apiKeyEnv')
    if (definition.auth === 'chatgpt' && hasSecret) defect('provider', 'ChatGPT credentials come from the sign-in flow, not an API key')
    const document = parseRegistryDocument(await read(directory, 'models.yml'))
    if (document.hasIn(['providers', id])) defect('provider', 'duplicate provider ID')
    document.setIn(['providers', id], definition)
    entries = validateDashboardDraft(document.toJS({ maxAliasCount: 0 }), {})
    await atomicWrite(directory, 'models.yml', String(document))
  } catch (error) { return failure(error, 'provider') }

  let env = false, attempted = false, complete = definition.auth === 'chatgpt'
  if (hasSecret) {
    try {
      validateProviderSecret(definition.apiKeyEnv, secret)
      attempted = true
      await storeProviderSecret(directory, definition.apiKeyEnv, secret)
      env = complete = true
    } catch {
      // The YAML-first registration stays available for a secret-only retry.
    }
  } else if (!complete) {
    try { complete = !missing(environment(await read(directory, '.env', true), 'adjacent .env')[definition.apiKeyEnv]) } catch {
      // An unreadable credential cannot establish registration completeness.
    }
  }
  try { await raiseCredentialHolds(directory, entries, attempted ? [definition.apiKeyEnv] : [], id) } catch (error) {
    return { ...failure(error, 'pending'), committed: { yaml: true, env } }
  }
  return { ok: true, incomplete: complete ? false : { providerId: id, secretEnv: definition.apiKeyEnv },
    ...(hasSecret && !env ? { committed: { yaml: true, env: false } } : {}) }
}

export async function writeProviderSecret(directory, secretEnv, value) {
  let entries
  try {
    const registry = parseRegistryDocument(await read(directory, 'models.yml')).toJS({ maxAliasCount: 0 })
    entries = validateDashboardDraft(registry, {})
    if (!envKey(secretEnv) || !Object.values(registry.providers).some(provider => provider.apiKeyEnv === secretEnv)) {
      defect('secret', 'expected a registered provider credential key')
    }
    validateProviderSecret(secretEnv, value)
  } catch (error) { return failure(error, 'secret') }
  let writeFailure
  try { await storeProviderSecret(directory, secretEnv, value) } catch (error) { writeFailure = failure(error, 'secret') }
  // A failed write cannot confirm commit; env:false still requires holds for uncertain live values.
  const committed = { yaml: false, env: !writeFailure }
  try { await raiseCredentialHolds(directory, entries, [secretEnv]) } catch (error) {
    return { ...failure(error, 'pending'), committed }
  }
  return writeFailure ? { ...writeFailure, committed } : { ok: true }
}

async function editModelConfiguration(directory, change) {
  let affected
  try {
    const document = parseRegistryDocument(await read(directory, 'models.yml'))
    const before = validateDashboardDraft(document.toJS({ maxAliasCount: 0 }), {})
    const { id, harness } = change(document)
    const after = validateDashboardDraft(document.toJS({ maxAliasCount: 0 }), {})
    // Departing and arriving models both need holds until the runtime adopts the new projection.
    affected = harness ? [harness] : harnesses.filter(runtime =>
      [...before[runtime], ...after[runtime]].some(entry => entry.id === id))
    await atomicWrite(directory, 'models.yml', String(document))
  } catch (error) { return failure(error, 'model') }
  try {
    for (const harness of affected) await setPending(directory, harness, 'model')
  } catch (error) {
    return { ...failure(error, 'pending'), committed: { yaml: true, env: false } }
  }
  return { ok: true }
}

export async function addModel(directory, model) {
  return editModelConfiguration(directory, document => {
    if (!record(model)) defect('model', 'expected model definition')
    const { id, ...definition } = model
    if (typeof id !== 'string') defect('model', 'expected canonical model ID')
    if (document.hasIn(['models', id])) defect('model', 'duplicate model ID')
    document.setIn(['models', id], definition)
    return { id }
  })
}

export async function updateModel(directory, id, model) {
  return editModelConfiguration(directory, document => {
    if (typeof id !== 'string' || !document.hasIn(['models', id])) defect('model', 'unknown model ID')
    if (!record(model)) defect('model', 'expected model definition')
    if (Object.hasOwn(model, 'id') && model.id !== id) defect('model', 'an edit cannot change the canonical model ID')
    const definition = { ...model }
    delete definition.id
    document.setIn(['models', id], definition)
    return { id }
  })
}

export async function removeModel(directory, id) {
  return editModelConfiguration(directory, document => {
    if (typeof id !== 'string' || !document.hasIn(['models', id])) defect('model', 'unknown model ID')
    document.deleteIn(['models', id])
    return { id }
  })
}

export async function setRuntimeDefault(directory, harness, id) {
  return editModelConfiguration(directory, document => {
    if (!harnesses.includes(harness)) defect('defaults', 'unknown runtime')
    document.setIn(['defaults', harness], id)
    return { harness }
  })
}

function repairRuntimeState(registry, entries, harness) {
  return {
    model: {
      // Validated entries already resolve eligibility, native aliases and reasoning per harness.
      entries: new Map(entries[harness].map(({ definition, ...entry }) => [entry.id, {
        ...entry, definition: { baseUrl: definition.baseUrl, api: definition.api, auth: definition.auth },
      }])),
      default: registry.defaults[harness], runtime: registry.runtimes[harness],
    },
    credential: new Map(entries[harness].map(entry => [entry.id, entry.definition.apiKeyEnv])),
  }
}

export async function saveRegistry(directory, source) {
  let affected
  try {
    const registry = parseRegistryDocument(source).toJS({ maxAliasCount: 0 })
    const after = validateDashboardDraft(registry, {})
    let previous, before
    try {
      previous = parseRegistryDocument(await read(directory, 'models.yml')).toJS({ maxAliasCount: 0 })
      before = validateDashboardDraft(previous, {})
    } catch { /* An invalid or missing before-state cannot establish any runtime is unchanged. */ }
    affected = harnesses.map(harness => {
      if (!before) return [harness, 'model']
      const oldState = repairRuntimeState(previous, before, harness)
      const newState = repairRuntimeState(registry, after, harness)
      if (!isDeepStrictEqual(oldState.model, newState.model)) return [harness, 'model']
      return [harness, isDeepStrictEqual(oldState.credential, newState.credential) ? 'none' : 'credential']
    })
    await atomicWrite(directory, 'models.yml', source)
  } catch (error) {
    return { ok: false, errors: [failure(error, 'registry').error] }
  }
  try {
    for (const [harness, kind] of affected) if (kind !== 'none') await setPending(directory, harness, kind)
  } catch (error) {
    return { ...failure(error, 'pending'), committed: { yaml: true } }
  }
  return { ok: true }
}

/** Resolved credential values for a route that must present one; never returned to a caller. */
export async function readDashboardSecrets(directory) {
  return environment(await read(directory, '.env', true), 'adjacent .env')
}

export async function readDashboardState(directory) {
  const pending = await readPending(directory)
  try {
    const registry = parseRegistryDocument(await read(directory, 'models.yml')).toJS({ maxAliasCount: 0 })
    const secrets = environment(await read(directory, '.env', true), 'adjacent .env')
    validateDashboardDraft(registry, secrets)
    const incomplete = Object.entries(registry.providers)
      .filter(([, provider]) => provider.enabled !== false && provider.auth !== 'chatgpt' && missing(secrets[provider.apiKeyEnv]))
      .map(([providerId, provider]) => ({ providerId, secretEnv: provider.apiKeyEnv }))
    return { valid: true, registry, incomplete, pending }
  } catch {
    return { valid: false, registry: null, incomplete: [], pending }
  }
}
