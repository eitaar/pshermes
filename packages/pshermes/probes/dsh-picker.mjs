// Invoked by run.mjs dsh-picker, never against an existing Host or browser profile.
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
assert.ok(basename(dirname(home)).startsWith('pshermes-provider-dsh-picker-'))
assert.equal(await readFile(join(home, 'picker-fixture'), 'utf8'), 'isolated picker')
const registry = join(home, 'registry'), provider = join(home, 'provider')
assert.equal(resolve(process.env.PROBE_DIRECTORY), provider)
const dshHome = join(home, 'dsh'), profile = join(dshHome, 'profiles', 'web'), patch = join(profile, 'cordis.patch.yml')
const workspace = join(home, 'workspace'), pi = join(home, 'pi'), hermes = join(home, 'hermes')
for (const path of [registry, workspace, pi, hermes, join(profile, 'node_modules', '@pshermes')]) await mkdir(path, { recursive: true })
const dependencies = {}
for (const [name, dir] of [['session', 'pshermes-session'], ['hermes-adapter', 'pshermes-hermes-adapter']]) {
  const target = fileURLToPath(new URL(`../../${dir}/`, import.meta.url))
  await symlink(target, join(profile, 'node_modules', '@pshermes', name), process.platform === 'win32' ? 'junction' : 'dir')
  dependencies[`@pshermes/${name}`] = `file:${target.replaceAll('\\', '/')}`
}
await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'isolated-picker', private: true, dependencies,
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...Object.keys(dependencies)] } } }))
await copyFile(new URL('picker-tool.mjs', import.meta.url), join(profile, 'picker-tool.mjs'))
const rows = [
  { insert: [{ id: 'picker-fixture', name: './picker-tool.mjs' }] },
  { id: 'session-title-llm', disabled: true },
  { id: 'llm-pi-ai', config: { providers: { neighbor: { api: 'openai-responses', baseURL: 'http://127.0.0.1:1/v1', models: [{ id: 'neighbor-model' }] } } } },
  { id: 'pshermes-hermes-adapter', config: { localProviderDirectory: provider, modelRegistryDir: registry, cwd: workspace } },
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
const hashes = () => Promise.all(files.map(async p => createHash('sha256').update(await readFile(p)).digest('hex')))
const expectedHashes = await hashes()
const { key: hostKey } = JSON.parse(await readFile(join(provider, '.pshermes-provider-host.json'), 'utf8'))

const system = Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].flatMap(k => process.env[k] ? [[k, process.env[k]]] : []))
const host = spawn(process.execPath, [dsh, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
  cwd: workspace, env: { ...system, DSH_HOME: dshHome, HERMES_HOME: hermes, PI_CODING_AGENT_DIR: pi, PSHERMES_MODEL_CONFIG_DIR: registry,
    PI_OFFLINE: '1', HERMES_DISABLE_LAZY_INSTALLS: '1', DSH_TELEMETRY_DISABLED: '1', PROBE_TICK: process.env.PROBE_TICK,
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
    output = await exec(browser, ['--json', '--session', session, ...args], { windowsHide: true, timeout: 25000, maxBuffer: 2 * 1024 * 1024,
      env: { ...system, AGENT_BROWSER_ALLOWED_DOMAINS: '127.0.0.1', AGENT_BROWSER_EXECUTABLE_PATH: chrome,
        AGENT_BROWSER_DEFAULT_TIMEOUT: '12000', AGENT_BROWSER_IDLE_TIMEOUT_MS: '90000' } })
  } catch (error) { output = error }
  let result
  try { result = JSON.parse(output.stdout) } catch { throw new Error(`No agent-browser JSON for ${args[0]}`) }
  if (!result.success) throw new Error(`Browser ${args[0]} failed: ${result.error}`)
  return result.data
}
const ev = async js => (await ab('eval', '-b', Buffer.from(js).toString('base64'))).result
const slot = '[data-slot="conversation.input.model"] button'
const editor = '[role="textbox"][data-lexical-editor][contenteditable="true"]'
const label = model => model.replace(/^[^/@]+@[^/]+\//u, 'openai/')
const radio = model => `[role="menuitemradio"][title="${label(model)}"]`
const element = selector => `document.querySelector(${JSON.stringify(selector)})`
const sid = 'document.querySelector("[data-conversation-session]")?.dataset.conversationSession'
async function openPicker() {
  await ab('click', slot)
  await ab('wait', '[role="menuitem"]')
  await ab('click', '[role="menuitem"]:first-of-type')
  await ab('wait', radio(A))
}
async function chooseEffort(name) {
  await ab('click', slot)
  await ab('click', '[role="menuitem"]:nth-of-type(2)')
  await ab('find', 'role', 'menuitemradio', 'click', '--name', name, '--exact')
  await ab('wait', '--fn', `${element(slot)}?.getAttribute('aria-label')?.includes(${JSON.stringify(name)})`)
}
async function prompt(input, output) {
  await ab('focus', editor)
  await ab('keyboard', 'inserttext', input)
  await ab('press', 'Enter')
  await ab('wait', '--text', output)
}
try {
  const deadline = Date.now() + 90000
  const loginUrl = /http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/
  while (!loginUrl.test(log)) {
    assert.ok(Date.now() < deadline && host.exitCode === null && !host.signalCode, 'isolated dsh did not become ready')
    await delay(100)
  }
  const [login] = log.match(loginUrl), origin = new URL(login).origin
  const path = '/api/pshermes/provider/models'
  assert.equal((await fetch(origin + path, { redirect: 'manual' })).status, 401)
  stage = 'open isolated conversation'; opened = true
  await ab('open', login); await ab('wait', '--fn', '!!window.__ModuleLoader__')
  await ab('press', 'Escape')
  if (!await ev(`!!${element(slot)}`)) {
    if (await ev('!!document.querySelector(\'button[aria-label="Open sidebar"]\')')) await ab('click', 'button[aria-label="Open sidebar"]')
    await ab('wait', 'button[aria-label="New session"]')
    await ab('find', 'last', 'button[aria-label="New session"]', 'click')
  }
  const current = `${element(slot)}?.getAttribute('aria-label')`
  await ab('wait', '--fn', `${current}?.includes(${JSON.stringify(label(A))})`)
  const id = await ev(sid)
  assert.ok(id)
  stage = 'warm A'
  if (label(A) !== A) await chooseEffort('High')
  await prompt('first fixture input', 'first fixture reply')
  await openPicker()
  assert.equal(await ev(`${element(radio(A))}.getAttribute('aria-checked')`), 'true')
  assert.equal(await ev(`!!${element(radio(B))}`), false)
  await ab('wait', radio('neighbor-model'))
  await ab('press', 'Escape'); await ab('press', 'Escape')
  assert.equal(await ev(`${element(slot)}.getAttribute('aria-expanded')`), 'false')
  const documentId = randomUUID()
  await ev(`window.__pickerProbe = ${JSON.stringify(documentId)}`)
  stage = 'reopen after upstream-only B addition'
  await writeFile(join(home, 'upstream-add-b'), 'upstream lists B', { flag: 'wx' })
  await openPicker(); await ab('wait', radio(B))
  const seen = await ev("Array.from(document.querySelectorAll('[role=menuitemradio]'), n => [n.title,n.getAttribute('aria-checked'),n.disabled])")
  for (const row of [[label(A),'true',false],[label(B),'false',false],['neighbor-model','false',false]]) assert.ok(seen.some(actual => JSON.stringify(actual) === JSON.stringify(row)))
  assert.deepEqual(await hashes(), expectedHashes)
  stage = 'select and send B'
  await ab('click', radio(B)); await ab('wait', '--fn', `${current}?.includes(${JSON.stringify(label(B))})`)
  if (label(B) !== B) await chooseEffort('Max')
  await prompt('second fixture input', 'offline complete')
  assert.equal(await ev(sid), id)
  assert.equal(await ev('window.__pickerProbe'), documentId)
  assert.equal(host.exitCode, null); assert.equal(host.signalCode, null)
  assert.deepEqual(await hashes(), expectedHashes)
  const page = await ev('({text:document.body.innerText, resources:performance.getEntriesByType("resource").map(r=>r.name)})')
  assert.ok(![process.env.PROBE_LOCAL, hostKey].some(key => JSON.stringify(page).includes(key)))
  assert.ok(page.resources.some(name => new URL(name,origin).pathname === path))
  console.log(`Stock picker: A still checked on reopen; B selected; same conversation, document and Host; ${files.length} unchanged config hashes`)
} catch (error) {
  const redact = value => String(value).replaceAll(process.env.PROBE_LOCAL, '[redacted]').replaceAll(hostKey, '[redacted]').replace(/token=\S+/gi, 'token=[private]')
  console.error(`Picker failure at ${stage}: ${redact(error.message)}`)
  const diagnostics = log.split(/\r?\n/).filter(line => /error|warn|failed/i.test(line)).slice(-8).join('\n')
  console.error(`Host diagnostics: ${redact(diagnostics).slice(-1400)}`)
  process.exitCode = 1
} finally {
  try {
    if (opened) await ab('close')
  } finally {
    if (host.exitCode === null && !host.signalCode) host.kill()
    await exit
  }
}
