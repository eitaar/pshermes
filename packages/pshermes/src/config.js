// Connection configuration for the local provider.
// One YAML file: connections (baseUrl + apiKeyEnv or siwc), the local inference key,
// and which models are chat-capable. Kept deliberately close to models.yml vocabulary.

import { readFile } from 'node:fs/promises'
import { levels, loadAddedConnections } from './saved-connections.js'
import { randomBytes } from 'node:crypto'
import { parse } from 'yaml'
import { siwcBase } from './siwc-bridge.js'

export const configError = message => Object.assign(new Error(message), { code: 'pshermes/config-invalid' })

const readEnv = name => {
  const value = process.env[name]
  if (typeof value !== 'string' || !value.trim()) throw configError(`environment variable ${name} is empty; set it before starting pshermes`)
  return value.trim()
}

/** Load and validate the provider configuration. */
export async function loadConfig(file) {
  let raw
  try { raw = await readFile(file, 'utf8') }
  catch { throw configError(`cannot read ${file}`) }
  let doc
  try { doc = parse(raw) }
  catch { throw configError(`${file} is not valid YAML`) }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw configError(`${file} must be a mapping`)

  const inferenceKey = typeof doc.inferenceKey === 'string' && doc.inferenceKey.trim()
    ? doc.inferenceKey.trim()
    : readEnv('PSHERMES_INFERENCE_KEY')
  if (!inferenceKey || inferenceKey.length < 16) throw configError('inferenceKey must be at least 16 characters')

  // Pi and Hermes hold this port in their native provider rows, so it cannot be ephemeral: a port
  // that changed per launch would leave them pointed at a dead listener.
  const port = doc.port
  if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65535)) {
    throw configError('port must be an integer between 1024 and 65535')
  }

  const entries = doc.connections
  if (entries === null || typeof entries !== 'object' || Array.isArray(entries) || !Object.keys(entries).length) {
    throw configError('connections must be a non-empty mapping')
  }
  const connections = {}
  for (const [id, entry] of Object.entries(entries)) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id) || ['constructor', 'prototype', '__proto__'].includes(id)) throw configError('Invalid connection id')
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw configError(`connections.${id} must be a mapping`)
    let url
    try { url = new URL(entry.baseUrl) }
    catch { throw configError(`connections.${id}.baseUrl must be an absolute URL`) }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw configError(`connections.${id}.baseUrl must be a plain http(s) URL`)
    }
    const auth = entry.auth
    if (auth === 'siwc') {
      if (entry.baseUrl !== siwcBase && entry.baseUrl !== `${siwcBase}/`) throw configError(`connections.${id}: invalid SIWC endpoint`)
      connections[id] = { id, baseUrl: siwcBase, auth: 'siwc' }
    } else if (typeof auth === 'undefined' || auth === 'api-key') {
      if (!entry.apiKeyEnv) throw configError(`connections.${id}: apiKeyEnv is required when auth is api-key`)
      const reasoningLevels = entry.reasoningLevels
      if (reasoningLevels !== undefined && (!Array.isArray(reasoningLevels) || !reasoningLevels.length
        || new Set(reasoningLevels).size !== reasoningLevels.length || !reasoningLevels.every(level => levels.includes(level)))) {
        throw configError(`connections.${id}.reasoningLevels must list known efforts`)
      }
      connections[id] = { id, baseUrl: url.origin + (url.pathname.replace(/\/$/, '')), auth: 'api-key', apiKey: readEnv(entry.apiKeyEnv),
        ...(reasoningLevels ? { reasoningLevels } : {}) }
    } else {
      throw configError(`connections.${id}.auth must be "siwc" or "api-key"`)
    }
  }

  if (doc.chatModels !== undefined) throw configError('chatModels overrides are not supported; use the upstream catalog')
  await loadAddedConnections(file, connections, inferenceKey)
  return { file, inferenceKey, connections, ...(port === undefined ? {} : { port }) }
}

/** Generate a fresh inference key for first-time setup. Management UI uses this. */
export const generateInferenceKey = () => randomBytes(24).toString('base64url')
