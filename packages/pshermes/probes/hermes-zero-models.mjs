// Opt-in acceptance: does real Hermes start on a config.yaml that declares NO models?
//
// The Pi counterpart is pi-zero-models.mjs. This one answers the Hermes half of ADR-0147/P1: the
// projection writes one `pshermes` row plus its Chat Completions companion and no model entries,
// and the native backend must load that configuration.
//
// It deliberately stops at startup and identity verification. A turn would need the gateway
// contract; what is unproven without a full turn is inference, not configuration acceptance, and
// inference already travels the loopback path the Pi probe exercises.
//
// Everything is disposable: temp roots, a temp HERMES_HOME, a temp gateway lock directory.
// Usage: node probes/hermes-zero-models.mjs <path-to-hermes.exe>
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { stringify, parseDocument, parse } from 'yaml'
import { prepareModelConfiguration, publishModelConfiguration } from '../../pshermes-hermes-adapter/src/model-configuration.js'
import { startBackend } from '../../pshermes-hermes-adapter/src/backend.js'

const hermesBin = process.argv[2]
assert.ok(hermesBin, 'supply the installed Hermes binary path')
// A prepared isolated runtime is supplied, as `hermes-picker.mjs` requires PSHERMES_HERMES_BIN to be:
// `hermes serve` does not provision its own dependency environment.
const hermes = process.env.PSHERMES_HERMES_HOME
assert.ok(hermes, 'supply a prepared isolated HERMES_HOME in PSHERMES_HERMES_HOME')
assert.match(hermes, /zero-model|hermes-probe/i, 'refusing a HERMES_HOME that is not an isolated probe home')
const MODEL = 'fixture/a'
const root = await mkdtemp(join(tmpdir(), 'pshermes-hermes-zero-model-'))
const directory = join(root, 'central')
const pi = join(root, 'pi')
// discoverBackend reads a rendezvous record; keep it out of the owner's real state directory.
const lockDir = join(root, 'locks')
const dsh = join(root, 'dsh', 'profiles', 'probe', 'cordis.patch.yml')
await Promise.all([directory, pi, lockDir, dirname(dsh)].map(path => mkdir(path, { recursive: true })))
const registry = {
  version: 1,
  providers: { pshermes: { baseUrl: 'http://127.0.0.1:64321/v1', api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' } },
  // The whole point: no models. Hermes must load the provider rows and nothing else.
  models: {},
  defaults: { pi: MODEL, hermes: MODEL, dsh: MODEL },
  runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } },
}
await writeFile(join(directory, 'models.yml'), stringify(registry))
await writeFile(join(directory, '.env'), 'LOCAL_INFERENCE=probe-inference-key\n', { mode: 0o600 })
await writeFile(dsh, '- id: pshermes-hermes-adapter\n  config:\n    sessionId: probe-session\n')
const patch = parseDocument(await readFile(dsh, 'utf8'))
patch.contents.items[0].setIn(['config', 'localProviderDirectory'], directory)
await writeFile(dsh, patch.toString())
await writeFile(join(pi, 'models.json'), '{}')
await writeFile(join(pi, 'settings.json'), '{}')
await writeFile(join(hermes, 'config.yaml'), '{}')

const plan = await prepareModelConfiguration(directory)
assert.equal(plan.localDsh?.directory, directory, 'the zero-model registry did not activate the local route')
assert.deepEqual(plan.entries.hermes, [], 'a zero-model registry must project no Hermes model entries')
await publishModelConfiguration(plan)

// The two native rows Hermes receives, and the default, with no per-model entries at all.
const config = parse(await readFile(join(hermes, 'config.yaml'), 'utf8'))
assert.ok(config.providers?.pshermes, 'Hermes received no pshermes provider row')
assert.ok(config.providers['pshermes-chat'], 'Hermes lost the Chat Completions companion row')
assert.equal(config.providers.pshermes.transport, 'codex_responses')
assert.equal(config.providers['pshermes-chat'].transport, 'chat_completions')
// The loopback holds the upstream credential: no key_cmd points back at the Host, and the inline
// key stays empty so Hermes reads key_env instead.
for (const row of [config.providers.pshermes, config.providers['pshermes-chat']]) {
  assert.equal(Object.hasOwn(row, 'key_cmd'), false, 'key_cmd')
  assert.equal(row.api_key, '', 'api_key')
}
assert.equal(config.providers.pshermes.key_env, 'LOCAL_INFERENCE')
assert.deepEqual(config.providers.pshermes.models ?? {}, {}, 'Hermes must receive no per-model rows')
assert.equal(config.model.provider, 'custom:pshermes')
assert.equal(config.model.default, MODEL)

// Real Hermes on that file, through the adapter's own launcher.
const token = randomBytes(24).toString('hex')
const log = { error: (...args) => process.stderr.write(`${args.join(' ')}\n`), warn: () => {}, info: () => {}, debug: () => {} }
let backend
try {
  backend = await startBackend(hermesBin, token, log, {
    HERMES_HOME: hermes, HERMES_DISABLE_LAZY_INSTALLS: '1', HERMES_GATEWAY_LOCK_DIR: lockDir,
  })
  assert.equal(backend.owned, true, 'the probe attached to a backend it did not start')
  const identity = await fetch(`http://127.0.0.1:${backend.port}/api/host/identity`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Hermes-Token': token }, redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  assert.equal(identity.status, 200, 'the isolated Hermes backend did not answer its identity route')
  const body = await identity.json()
  assert.equal(body.role, 'serve')
  process.stdout.write('hermes zero-model acceptance: PASS\n')
} finally {
  await backend?.stopAndWait?.()
}
