import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const hermesAuthSentinel = 'pshermes-siwc://openai:managed'
const hash = value => createHash('sha256').update(value).digest('hex')
const optional = async file => {
  try { return await readFile(file, 'utf8') }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error }
}

/** A separate home keeps ambient native credentials and auxiliary billing routes out of SIWC. */
export async function prepareHermesAuthentication(directory, entries, defaultModel) {
  const models = entries.filter(entry => entry.definition.auth === 'chatgpt')
  if (!models.length) return undefined
  const selected = defaultModel?.definition.auth === 'chatgpt' ? defaultModel : models[0]
  const home = join(directory, 'generated', 'hermes-chatgpt')
  const source = await readFile(new URL('./hermes-siwc-provider.py', import.meta.url), 'utf8')
  const definition = { name: 'openai', base_url: hermesAuthSentinel, api_mode: 'codex_responses',
    api_key: 'managed-access-only', enabled: true, discover_models: false,
    models: Object.fromEntries(models.map(entry => [entry.model, { name: entry.name, context_length: entry.capabilities.contextWindow }])) }
  const files = {
    'config.yaml': JSON.stringify({ model: { default: selected.model, provider: 'custom:openai',
      base_url: hermesAuthSentinel, api_mode: 'codex_responses', api_key: 'managed-access-only', context_length: selected.capabilities.contextWindow },
    providers: { openai: definition }, compression: { enabled: false }, agent: { environment_probe: false },
    dashboard: { turn_isolation: false },
    auxiliary: { background_review: { enabled: false }, title_generation: { enabled: false, model_upgrade_enabled: false } } }, null, 2) + '\n',
    '.env': '',
    'plugins/model-providers/pshermes-siwc/plugin.yaml': 'name: pshermes-siwc\nkind: model-provider\nversion: 1.0.0\n',
    'plugins/model-providers/pshermes-siwc/__init__.py': source,
  }
  const manifest = join(home, '.pshermes-configuration.json')
  const before = await optional(manifest)
  let previous = {}
  try {
    if (before !== undefined) previous = JSON.parse(before)
    if (!previous || typeof previous !== 'object' || Array.isArray(previous)
      || Object.keys(previous).some(key => !Object.hasOwn(files, key))) throw new Error()
  } catch { throw new Error('Managed Hermes configuration manifest invalid') }
  const writes = []
  for (const [relative, content] of Object.entries(files)) {
    const file = join(home, relative)
    const old = await optional(file)
    // config.yaml is a generated file in a generated home, and Hermes rewrites it whenever it
    // serves a turn: the projection wins there. The plugin pshermes installs is worth guarding.
    const guarded = relative !== 'config.yaml'
    if (guarded && old !== undefined && hash(old) !== previous[relative]) throw new Error('Managed Hermes configuration was changed outside central configuration')
    if (guarded && old === undefined && previous[relative] !== undefined) throw new Error('Managed Hermes configuration is missing')
    writes.push({ file, content, before: old })
  }
  writes.push({ file: manifest, content: JSON.stringify(Object.fromEntries(Object.entries(files).map(([key, value]) => [key, hash(value)]))) + '\n', before })
  return { home, writes, helper: fileURLToPath(new URL('./hermes-auth-helper.mjs', import.meta.url)) }
}

export function hermesAuthenticationEnvironment(directory, configuration, inherited = process.env) {
  const environment = Object.fromEntries(Object.keys(inherited).map(key => [key, undefined]))
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'LOCALAPPDATA']) {
    if (inherited[key] !== undefined) environment[key] = inherited[key]
  }
  return { ...environment, HOME: configuration.home, USERPROFILE: configuration.home, APPDATA: configuration.home,
    HERMES_HOME: configuration.home, HERMES_GATEWAY_LOCK_DIR: join(configuration.home, 'gateway-locks'),
    PSHERMES_MODEL_CONFIG_DIR: directory, PSHERMES_AUTH_NODE: process.execPath, PSHERMES_AUTH_HELPER: configuration.helper,
    HERMES_DISABLE_LAZY_INSTALLS: '1' }
}
