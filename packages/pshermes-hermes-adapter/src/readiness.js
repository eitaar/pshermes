import { lstat, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parseDocument, isMap, isSeq } from 'yaml'
import { createCentralAuth } from './central-auth.js'
import { prepareModelConfiguration } from './model-configuration.js'
import { defect } from './model-registry.js'

/** An empty variable names nothing; only a non-empty value can redirect the documented location. */
export const orUndefined = value => value || undefined

/** A relative location names a different directory per working directory, so only an absolute one is used. */
const absoluteOr = (value, fallback) => (value && isAbsolute(value) ? value : fallback)

/**
 * The documented location a fresh install grows into; the CLI used to demand this explicitly.
 * `%LOCALAPPDATA%\pshermes\config` is what README.md:56 tells the owner to set by hand.
 */
export const defaultModelRegistryDir = (env = process.env) => process.platform === 'win32'
  ? join(absoluteOr(orUndefined(env.LOCALAPPDATA), join(homedir(), 'AppData', 'Local')), 'pshermes', 'config')
  : join(absoluteOr(orUndefined(env.XDG_CONFIG_HOME), join(homedir(), '.config')), 'pshermes')

function defectText(location, message) {
  try { defect(location, message) } catch (sanitized) { return sanitized.message }
}

/**
 * Equal meaning in different bytes: a live Apply lets dsh serialize its own profile, so its formatting,
 * quoting and key order are not drift. A tag IS the meaning — a literal and a same-text `!!js`
 * expression are different rows — so every node's tag travels with its value instead of being dropped
 * by `toJS`. A parse the reader itself calls malformed is not meaning: yaml records those errors and
 * the recovered nodes would still convert, letting truncated bytes compare equal to a whole profile.
 */
const sameYamlMeaning = (left, right) => {
  const comparable = source => {
    const document = parseDocument(source)
    // Malformed is never a meaning, and a sentinel would compare equal to itself for two bad inputs.
    if (document.errors.length) throw document.errors[0]
    return comparableNode(document.contents)
  }
  try { return isDeepStrictEqual(comparable(left), comparable(right)) } catch { return false }
}

/** Tag, then value, then key order-independent children; an alias compares as the name it repeats. */
function comparableNode(node) {
  if (isSeq(node)) return ['seq', node.tag ?? null, node.items.map(comparableNode)]
  if (isMap(node)) {
    const pairs = node.items.map(pair => [comparableNode(pair.key), comparableNode(pair.value)])
    return ['map', node.tag ?? null, pairs.sort(([left], [right]) => {
      const a = JSON.stringify(left), b = JSON.stringify(right)
      return a === b ? 0 : a < b ? -1 : 1
    })]
  }
  return ['scalar', node?.tag ?? null, node?.toJSON?.() ?? null]
}

/** Only the defect channel's own text reaches the dashboard; raw parser errors never do. */
const sanitizedDefect = error => error?.message?.startsWith('Model configuration: ')
  ? error.message : defectText('readiness', 'cannot prepare the model configuration')

/** A defect that says the location itself is unclassifiable, so no store may be opened on it.
 * Shared so the service recognizes it without matching the text privately.
 */
export const absoluteDirectoryDefect = defectText('readiness', 'configuration directory must be absolute')

/** The same file named two ways; Windows paths are case-insensitive. */
export const sameLocation = (left, right) => process.platform === 'win32'
  ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right)

/**
 * Refusal for a plan whose dsh target is not the profile this Host is running: the settings seam
 * persists to the running profile, so publishing a plan aimed elsewhere would rewrite foreign rows.
 */
export const foreignProfileRefusal = 'The dsh configuration file does not belong to this running profile; publish from the profile that serves this dashboard.'

/**
 * The native Hermes home this machine serves. A projection aimed anywhere else would configure a
 * second installation, so the CLI preflight and the dashboard's first publish compare against it.
 */
export const liveHermesHome = (env = process.env) => env.HERMES_HOME ?? (process.platform === 'win32'
  ? join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'hermes') : join(homedir(), '.hermes'))

/** A directory entry is not a registry: only a regular file can be read without blocking. */
async function regularFile(file, stat) {
  try { return (await stat(file)).isFile() } catch { return false }
}

/**
 * The managed ChatGPT providers this plan actually projects. A registered provider no entry names
 * needs no account: nothing can be routed through it until a model references it.
 */
export const referencedChatgptProviders = plan => {
  const chatgpt = Object.entries(plan.registry.providers)
    .filter(([, provider]) => provider.auth === 'chatgpt' && provider.enabled !== false)
    .map(([id]) => id)
  return chatgpt.filter(id => Object.values(plan.entries).flat().some(entry => entry.providerId === id))
}

/**
 * A ChatGPT-backed route cannot serve until its owner is signed in, so the install is not ready yet.
 * The dashboard's Setup flow leads with sign-in, which is where an uninitialized install already lands.
 */
const requiresSignIn = async (plan, status) => referencedChatgptProviders(plan).length > 0
  && (await status()).state !== 'stored'

/**
 * What this Host can mount, decided before any service or route is registered.
 *
 * Value-based: the registry directory and its pending native publication decide it, so every state
 * is testable without a dsh binary.
 */
export async function readinessOf(config = {}, { prepare = prepareModelConfiguration, env = process.env,
  stat = lstat, authStatus } = {}) {
  const directory = config.modelRegistryDir ?? orUndefined(env.PSHERMES_MODEL_CONFIG_DIR)
  if (directory === undefined) return { state: 'uninitialized' }
  // A relative location cannot be classified: it names a different directory per working directory.
  if (!isAbsolute(directory)) return { state: 'validation', defect: absoluteDirectoryDefect }
  // An absent or unreadable registry is not a defect to repair: the dashboard can still initialize it.
  const registry = join(directory, 'models.yml')
  if (!await regularFile(registry, stat)) return { state: 'uninitialized' }
  // A file this Host cannot read is not a schema defect either; only the registry read reclassifies.
  try { await readFile(registry) } catch { return { state: 'uninitialized' } }
  let plan
  try { plan = await prepare(directory) } catch (error) { return { state: 'validation', defect: sanitizedDefect(error) } }
  const status = authStatus ?? (async () => (await createCentralAuth({ directory: join(directory, '.pshermes-auth') })).status())
  // Missing sign-in is not drift: nothing has been published against the account yet.
  if (await requiresSignIn(plan, status)) return { state: 'uninitialized' }
  const changed = plan.writes.filter(({ content, before }) => content !== before)
  if (!changed.length) return { state: 'active' }
  // The one write dsh may serialize itself is its own profile; any other drift is a real hold.
  return { state: changed.every(({ file, content, before }) => file === plan.targets?.dsh
    && sameYamlMeaning(content, before)) ? 'active' : 'stale' }
}
