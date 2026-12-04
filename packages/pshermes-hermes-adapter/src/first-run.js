import { lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '@pshermes/provider'
import { generateInferenceKey } from '@pshermes/provider/config'
import { siwcBase, createSiwcBridge } from '@pshermes/provider/siwc-bridge'
import { stringify } from 'yaml'
import { liveHermesHome } from './readiness.js'

/** The local provider's own credential name; the harnesses hold it and nothing else. */
export const inferenceKeyEnv = 'LOCAL_INFERENCE'

export const firstRunError = code => Object.assign(new Error(`first-run/${code}`), { code: `first-run/${code}` })

/** Pi's native agent directory: its own environment variable, then the documented default. */
export const defaultPiDirectory = (env = process.env) => env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent')

/** The port no published row can follow is not published, so the store names one that is free now. */
const freeLoopbackPort = () => new Promise((resolve, reject) => {
  const server = createNetServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
})

/**
 * The plan's chat offerings, read through the same server this Host will serve.
 *
 * The account is the only connection a fresh store has, so this is the whole catalog it can name a
 * default from. `config.file` places the transient bridge beside the registry, where the dashboard's
 * own sign-in already wrote the credential.
 */
async function chatgptPlanModels(directory) {
  const config = { file: join(directory, 'provider.yml'), inferenceKey: generateInferenceKey(),
    connections: { openai: { id: 'openai', baseUrl: siwcBase, auth: 'siwc' } } }
  const app = createServer({ config, siwc: createSiwcBridge(config) })
  const response = await app.fetch(new Request('http://127.0.0.1/v1/models', {
    headers: { authorization: `Bearer ${config.inferenceKey}` },
  }))
  if (!response.ok) return []
  const { data } = await response.json()
  return Array.isArray(data) ? data.map(row => row.id) : []
}

/**
 * Write the canonical store a fresh profile grows into.
 *
 * A fresh profile has no `models.yml`, so until now the owner had to hand-write the connection
 * registry and its inference key before the dashboard could publish anything. The store declares
 * only what pshermes itself serves: the loopback row, the signed-in account as its ChatGPT
 * connection, and the plan's own first chat model as every harness default. Nothing else is written
 * and nothing is published — the native projection stays the dashboard's explicit publish step.
 *
 * @param directory - the canonical configuration directory, already known to be absolute.
 * @param hermesHome - this machine's Hermes home, which is the only one a projection may target.
 * @param locations - native locations, injectable so a disposable profile can own them.
 * @returns the defaults the store names, and the port it published.
 * @throws `first-run/already-initialized` when a registry is already there, `first-run/models-unavailable`
 *   when the account lists no chat model. Both leave the directory as it was.
 */
export async function createFirstRunStore({ directory, hermesHome, locations = {},
  listModels = chatgptPlanModels, pickPort = freeLoopbackPort }) {
  try {
    await lstat(join(directory, 'models.yml'))
    throw firstRunError('already-initialized')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  // A default names a model the catalog serves; an account that lists none has nothing to start on.
  const model = (await listModels(directory))[0]
  if (model === undefined) throw firstRunError('models-unavailable')
  const port = await pickPort()
  const store = { version: 1,
    runtimes: { pi: { directory: locations.pi ?? defaultPiDirectory() },
      hermes: { directory: locations.hermes ?? hermesHome ?? liveHermesHome() } },
    providers: {
      pshermes: { baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-responses', apiKeyEnv: inferenceKeyEnv },
      openai: { baseUrl: siwcBase, api: 'openai-responses', auth: 'chatgpt' },
    },
    models: {},
    defaults: { pi: model, hermes: model, dsh: model } }
  const secretFile = join(directory, '.env')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  // `wx`: a store another initialize wrote first is never replaced, and a partial one is not left.
  await writeFile(secretFile, `${inferenceKeyEnv}='${generateInferenceKey()}'\n`, { mode: 0o600, flag: 'wx' })
  try {
    await writeFile(join(directory, 'models.yml'), stringify(store), { mode: 0o600, flag: 'wx' })
  } catch (error) {
    // A registry without its adjacent key is a store no publish could ever prepare.
    await rm(secretFile, { force: true })
    throw error
  }
  return { defaults: store.defaults, port }
}
