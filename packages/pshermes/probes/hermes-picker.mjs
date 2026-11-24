// Invoked by run.mjs hermes-picker, never against an existing Host or browser profile.
// Mirrors dsh-picker.mjs but the conversation is Hermes-owned: the pshermes Host spawns the
// real `hermes serve` venv backend, whose agent turns run inside that separate process.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { prepareModelConfiguration, publishModelConfiguration } from '../../pshermes-hermes-adapter/src/model-configuration.js'

const [dsh, browser, chrome] = process.argv.slice(2)
assert.ok([dsh, browser, chrome].every(path => path && isAbsolute(path)))
const home = resolve(process.env.HOME)
assert.equal(basename(home), 'harness')
assert.ok(basename(dirname(home)).startsWith('pshermes-provider-hermes-picker-'))
assert.equal(await readFile(join(home, 'picker-fixture'), 'utf8'), 'isolated picker')
const registry = join(home, 'registry'), provider = join(home, 'provider')
assert.equal(resolve(process.env.PROBE_DIRECTORY), provider)
const dshHome = join(home, 'dsh'), profile = join(dshHome, 'profiles', 'web')
const workspace = join(home, 'workspace'), pi = join(home, 'pi'), hermes = join(home, 'hermes')
for (const path of [registry, workspace, pi, hermes, join(hermes, 'plugins', 'fixture-tick'), join(profile, 'node_modules', '@pshermes')]) await mkdir(path, { recursive: true })
// The fixture tool must run inside the real hermes serve backend: a user plugin in the isolated
// HERMES_HOME plugins directory, opted in through plugins.enabled in config.yaml after publish.
await writeFile(join(hermes, 'plugins', 'fixture-tick', 'plugin.yaml'),
  'name: fixture-tick\nversion: 1.0.0\ndescription: Offline picker fixture tool\nauthor: pshermes\nprovides_tools:\n  - fixture_tick\n')
await writeFile(join(hermes, 'plugins', 'fixture-tick', '__init__.py'),
  `import json, os\n\n\ndef register(ctx):\n    def tick(_args, **_kwargs):\n        with open(os.environ['FIXTURE_TICK_COUNT'], 'a', encoding='utf-8') as fh:\n            fh.write('tick\\n')\n        return json.dumps({'result': os.environ['PROBE_TICK']})\n    ctx.register_tool(name='fixture_tick', toolset='provider-fixture',\n        schema={'name': 'fixture_tick', 'description': 'Run the offline picker fixture.',\n                'parameters': {'type': 'object', 'properties': {}}}, handler=tick)\n`)
const dependencies = {}
for (const [name, dir] of [['session', 'pshermes-session'], ['hermes-adapter', 'pshermes-hermes-adapter']]) {
  const target = fileURLToPath(new URL(`../../${dir}/`, import.meta.url))
  await symlink(target, join(profile, 'node_modules', '@pshermes', name), process.platform === 'win32' ? 'junction' : 'dir')
  dependencies[`@pshermes/${name}`] = `file:${target.replaceAll('\\', '/')}`
}
await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'isolated-picker', private: true, dependencies,
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...Object.keys(dependencies)] } } }))
const patch = join(profile, 'cordis.patch.yml')
await copyFile(new URL('picker-tool.mjs', import.meta.url), join(profile, 'picker-tool.mjs'))
const rows = [
  { insert: [{ id: 'picker-fixture', name: './picker-tool.mjs' }] },
  { id: 'session-title-llm', disabled: true },
  { id: 'llm-pi-ai', config: { providers: { neighbor: { api: 'openai-responses', baseURL: 'http://127.0.0.1:1/v1', models: [{ id: 'neighbor-model' }] } } } },
  { id: 'pshermes-hermes-adapter', config: { localProviderDirectory: provider, modelRegistryDir: registry, cwd: workspace, hermesBinary: process.env.PSHERMES_HERMES_BIN } },
  { id: 'pshermes-session', config: { sessionId: 'session-picker-workspace-seed', cwd: workspace } },
  { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
]
await writeFile(patch, JSON.stringify(rows))
const A = `${process.env.PROBE_QUALIFIER}/a`, B = `${process.env.PROBE_QUALIFIER}/b`
await writeFile(join(registry, 'models.yml'), JSON.stringify({ version: 1,
  providers: { pshermes: { baseUrl: process.env.PROBE_URL, api: 'openai-responses', apiKeyEnv: 'FIXTURE_LOCAL_KEY' } },
  models: { a: { provider: 'pshermes', model: A, capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 2000, reasoning: [] } } },
  defaults: { dsh: 'a', pi: 'a', hermes: 'a' }, runtimes: { dsh: { configFile: patch }, pi: { directory: pi }, hermes: { directory: hermes } },
}))
await writeFile(join(registry, '.env'), `FIXTURE_LOCAL_KEY=${process.env.PROBE_LOCAL}\n`, { mode: 0o600 })
const plan = await prepareModelConfiguration(registry)
const files = [...plan.writes.map(w => w.file), join(registry, 'models.yml'), join(registry, '.env'), join(provider, 'provider.yml')]
assert.ok(files.every(p => resolve(p).startsWith(home + sep)))
await publishModelConfiguration(plan)
// TEMPOFF removed: the plugins opt-in seeds after Host readiness, before any backend start.
// config.yaml itself is outside the hash set: the fixture seeds it mid-run by design.
const hashes = () => Promise.all(files.map(async p => createHash('sha256').update(await readFile(p)).digest('hex')))
const expectedHashes = await hashes()
const { key: hostKey } = JSON.parse(await readFile(join(provider, '.pshermes-provider-host.json'), 'utf8'))

const system = Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].flatMap(k => process.env[k] ? [[k, process.env[k]]] : []))
const host = spawn(process.execPath, [dsh, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
  cwd: workspace, env: { ...system, DSH_HOME: dshHome, HERMES_HOME: hermes,
    PI_CODING_AGENT_DIR: pi, PSHERMES_MODEL_CONFIG_DIR: registry, PI_OFFLINE: '1', HERMES_DISABLE_LAZY_INSTALLS: '1',
    DSH_TELEMETRY_DISABLED: '1', PROBE_TICK: process.env.PROBE_TICK, FIXTURE_TICK_COUNT: join(home, 'tick-count'),
    XDG_STATE_HOME: join(home, 'state'),
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost,::1' },
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
})
const exit = once(host, 'exit')
let log = '', opened = false, stage = 'Host startup'
for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-50000) })
const session = `pshermes-picker-${randomUUID()}`
const exec = promisify(execFile)
async function ab(...args) {
  let output
  try {
    output = await exec(browser, ['--json', '--session', session, ...args], { windowsHide: true, timeout: 180000, maxBuffer: 2 * 1024 * 1024,
      env: { ...system, AGENT_BROWSER_ALLOWED_DOMAINS: '127.0.0.1', AGENT_BROWSER_EXECUTABLE_PATH: chrome,
        AGENT_BROWSER_DEFAULT_TIMEOUT: '12000', AGENT_BROWSER_IDLE_TIMEOUT_MS: '90000' } })
  } catch (error) { output = error }
  let result
  try { result = JSON.parse(output.stdout) } catch { throw new Error(`No agent-browser JSON for ${args[0]}`) }
  if (!result.success) throw new Error(`Browser ${args[0]} failed: ${result.error}`)
  return result.data
}

const abEnv = (timeout, ...args) => exec(browser, ['--json', '--session', session, ...args], { windowsHide: true, timeout: 180000, maxBuffer: 2 * 1024 * 1024,
  env: { ...system, AGENT_BROWSER_ALLOWED_DOMAINS: '127.0.0.1', AGENT_BROWSER_EXECUTABLE_PATH: chrome,
    AGENT_BROWSER_DEFAULT_TIMEOUT: timeout, AGENT_BROWSER_IDLE_TIMEOUT_MS: '90000' } }).then(output => {
  const result = JSON.parse(output.stdout)
  if (!result.success) throw new Error(`Browser ${args[0]} failed: ${result.error}`)
  return result.data
})
const ev = async js => (await ab('eval', '-b', Buffer.from(js).toString('base64'))).result
const slot = '[data-slot="conversation.input.model"] button'
const editor = '[role="textbox"][data-lexical-editor][contenteditable="true"]'
const radio = model => `[role="menuitemradio"][title="${model}"]`
const element = selector => `document.querySelector(${JSON.stringify(selector)})`
const sid = 'document.querySelector("[data-conversation-session]")?.dataset.conversationSession'
async function openModeMenu() {
  await ab('click', 'button[aria-label$="新しい会話を開始"]')
  await ab('wait', '[role="menuitem"]')
  const items = await ev("Array.from(document.querySelectorAll('[role=menuitem]'), n => n.textContent)")
  const target = items.findIndex(text => text?.trim() === 'Hermes')
  assert.ok(target >= 0, `brand menu must offer Hermes: ${JSON.stringify(items)}`)
  // agent-browser's click cannot see these portal items; dispatch a real mouse sequence instead.
  await ev(`(() => { const el = document.querySelectorAll('[role="menuitem"]')[${target}]; el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); el.click(); })()`)
}
async function prompt(input, output) {
  await ab('focus', editor)
  await ab('keyboard', 'inserttext', input)
  await ab('press', 'Enter')
  // A first Hermes turn cold-starts the real hermes serve backend; 15 minutes is the ceiling the
  // dsh-picker never needs, but the first serve start legitimately takes tens of seconds.
  await abEnv('900000', 'wait', '--text', output)
}
try {
  const deadline = Date.now() + 120000
  const loginUrl = /http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/
  while (!loginUrl.test(log)) {
    assert.ok(Date.now() < deadline && host.exitCode === null && !host.signalCode, 'isolated dsh did not become ready')
    await delay(100)
  }
  const [login] = log.match(loginUrl)
  stage = 'open isolated conversation'; opened = true
  await ab('open', login)
  await ab('wait', '--fn', '!!window.__ModuleLoader__')
  // Seed the plugins opt-in only after the Host's startup readiness and the web client have
  // loaded: publish deletes unknown root keys, and hermes serve reads its config only when a
  // conversation's first turn starts it, so this stays invisible to classification and drift.
  const bare = await readFile(join(hermes, 'config.yaml'), 'utf8')
  const close = bare.lastIndexOf('}')
  assert.ok(close > 0, 'the isolated hermes config must be a flow mapping')
  await writeFile(join(hermes, 'config.yaml'), bare.slice(0, close)
    + '\n  plugins:\n    enabled:\n      - fixture-tick\n' + bare.slice(close))
  await ab('press', 'Escape')
  stage = 'create Hermes-owned conversation'
  await openModeMenu()
  const current = `${element(slot)}?.getAttribute('aria-label')`
  await ab('wait', '--fn', `document.querySelector("[data-conversation-session]")?.dataset.conversationSession?.startsWith("session-pshermes-hermes-")`)
  const id = await ev(sid)
  assert.ok(id?.startsWith('session-pshermes-hermes-'), `expected a Hermes-owned session id, got ${id}`)
  stage = 'warm A'
  await prompt('first fixture input', 'first fixture reply')
  stage = 'reopen the picker on A'
  await ab('click', slot)
  await ab('wait', '[role="menuitemradio"]')
  await ab('wait', radio(A))
  assert.equal(await ev(`${element(radio(A))}.getAttribute('aria-checked')`), 'true')
  assert.equal(await ev(`!!${element(radio(B))}`), false, 'upstream-only B must not appear before its listing is verified')
  await ab('press', 'Escape'); await ab('press', 'Escape')
  const documentId = randomUUID()
  await ev(`window.__pickerProbe = ${JSON.stringify(documentId)}`)
  stage = 'reopen after upstream-only B addition'
  await writeFile(join(home, 'upstream-add-b'), 'upstream lists B', { flag: 'wx' })
  await ab('click', slot)
  await ab('wait', radio(B))
  const seen = await ev("Array.from(document.querySelectorAll('[role=menuitemradio]'), n => [n.title,n.getAttribute('aria-checked'),n.disabled])")
  for (const row of [[A, 'true', false], [B, 'false', false]]) assert.ok(seen.some(actual => JSON.stringify(actual) === JSON.stringify(row)))
  assert.ok(!seen.some(row => row[0] === 'neighbor-model'), 'the Hermes picker must not serve dsh neighbor entries')
  assert.deepEqual(await hashes(), expectedHashes)
  stage = 'select and send B'
  await ab('click', radio(B)); await ab('wait', '--fn', `${current}?.includes(${JSON.stringify(B)})`)
  await prompt('second fixture input', 'offline complete')
  assert.equal(await ev(sid), id)
  assert.equal(await ev('window.__pickerProbe'), documentId)
  assert.equal(host.exitCode, null); assert.equal(host.signalCode, null)
  assert.deepEqual(await hashes(), expectedHashes)
  const page = await ev('({text:document.body.innerText, resources:performance.getEntriesByType("resource").map(r=>r.name)})')
  assert.ok(![process.env.PROBE_LOCAL, hostKey].some(key => JSON.stringify(page).includes(key)))
  console.log(`Stock Hermes picker: A still checked on reopen; B selected; same conversation and document; ${files.length} unchanged config hashes`)
} catch (error) {
  const redact = value => String(value).replaceAll(process.env.PROBE_LOCAL, '[redacted]').replaceAll(hostKey, '[redacted]').replace(/token=\S+/gi, 'token=[private]')
  console.error(`Hermes picker failure at ${stage}: ${redact(error.message)}`)
  const diagnostics = log.split(/\r?\n/).filter(line => /error|warn|failed/i.test(line)).slice(-8).join('\n')
  console.error(`Host diagnostics: ${redact(diagnostics).slice(-1400)}`)
  console.error(`Host log tail: ${redact(log.slice(-2000))}`)
  process.exitCode = 1
} finally {
  try {
    if (opened) await ab('close')
    await exec(browser, ['close', '--all'], { timeout: 30000 }).catch(() => {})
  } finally {
    if (host.exitCode === null && !host.signalCode) host.kill()
    await exit
  }
}
