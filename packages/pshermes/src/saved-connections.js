import { link, lstat, readFile, readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { stagePrivateFile } from '@pshermes/hermes-adapter/private-file'

const prefix = file => `.${basename(file)}.connection-`
const invalid = () => new Error('Invalid saved provider connection')
// Upstream listings rarely declare efforts for API-key catalogs; the owner may state them once.
export const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const stated = value => value === undefined
  || (Array.isArray(value) && value.length > 0 && value.length <= levels.length
    && new Set(value).size === value.length && value.every(level => levels.includes(level)))

export function validateConnection(input, ...reservedKeys) {
  if (!input || !['apiKey,baseUrl,id', 'apiKey,baseUrl,id,reasoningLevels'].includes(Object.keys(input).sort().join())) throw invalid()
  const { id, baseUrl, apiKey, reasoningLevels } = input
  if (!stated(reasoningLevels)) throw invalid()
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || ['constructor','prototype'].includes(id)) throw invalid()
  if (typeof apiKey !== 'string' || !/^[!-~]{1,8192}$/.test(apiKey) || reservedKeys.includes(apiKey)) throw invalid()
  if (typeof baseUrl !== 'string' || baseUrl.length > 2048) throw invalid()
  const url = new URL(baseUrl)
  if (url.username || url.password || url.hash || url.search || !(url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['127.0.0.1','[::1]','localhost'].includes(url.hostname)))) throw invalid()
  return { id, baseUrl: url.href.replace(/\/$/, ''), apiKey, auth: 'api-key',
    ...(reasoningLevels === undefined ? {} : { reasoningLevels }) }
}

export async function saveConnection(file, { id, baseUrl, apiKey, reasoningLevels }) {
  const target = join(dirname(file), `${prefix(file)}${id}.json`)
  const tmp = await stagePrivateFile(target, JSON.stringify({ id, baseUrl, apiKey,
    ...(reasoningLevels === undefined ? {} : { reasoningLevels }) }))
  // A hard link publishes the already-private file atomically and refuses an existing name.
  try { await link(tmp, target) } finally { await rm(tmp, { force: true }) }
}

export async function loadAddedConnections(file, connections, inferenceKey) {
  for (const name of await readdir(dirname(file))) {
    if (!name.startsWith(prefix(file)) || !name.endsWith('.json')) continue
    const target = join(dirname(file), name)
    const stat = await lstat(target)
    if (!stat.isFile() || stat.size > 16384 || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw invalid()
    let c
    try { c = validateConnection(JSON.parse(await readFile(target, 'utf8')), inferenceKey) } catch { throw invalid() }
    if (name !== `${prefix(file)}${c.id}.json` || Object.hasOwn(connections,c.id)) throw invalid()
    connections[c.id] = c
  }
}
