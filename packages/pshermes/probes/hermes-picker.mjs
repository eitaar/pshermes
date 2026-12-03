// Invoked by run.mjs hermes-picker, never against an existing Host or browser profile.
// Mirrors dsh-picker.mjs but the conversation is Hermes-owned: the pshermes Host spawns the
// real `hermes serve` venv backend, whose agent turns run inside that separate process.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import YAML from 'yaml'
import { prepareModelConfiguration, publishModelConfiguration } from '../../pshermes-hermes-adapter/src/model-configuration.js'

const breakdown = process.env.PROBE_BREAKDOWN === '1'
const ring = process.env.PROBE_RING_UI === '1'
const [dsh, chrome] = process.argv.slice(2)
assert.ok([dsh, chrome].every(path => path && isAbsolute(path)))
const home = resolve(process.env.HOME)
assert.equal(basename(home), 'harness')
assert.ok(basename(dirname(home)).startsWith('pshermes-provider-hermes-picker-'))
assert.equal(await readFile(join(home, 'picker-fixture'), 'utf8'), 'isolated picker')
const provider = join(home, 'provider'), registry = ring ? provider : join(home, 'registry')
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
  const installed = join(profile, 'node_modules', '@pshermes', name)
  if (breakdown && name === 'hermes-adapter') await (await import('./hermes-breakdown.mjs')).stageAdapter(target, installed)
  else await symlink(target, installed, process.platform === 'win32' ? 'junction' : 'dir')
  dependencies[`@pshermes/${name}`] = `file:${target.replaceAll('\\', '/')}`
}
await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'isolated-picker', private: true, dependencies,
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...Object.keys(dependencies)] } } }))
const patch = join(profile, 'cordis.patch.yml')
await copyFile(new URL('picker-tool.mjs', import.meta.url), join(profile, 'picker-tool.mjs'))
const rows = [
  { insert: [{ id: 'picker-fixture', name: './picker-tool.mjs' }] },
  { id: 'session-title-llm', disabled: true },
  ...(ring ? [{ id: 'agent-default-model', config: { provider: 'neighbor', model: 'neighbor-model' } }] : []),
  { id: 'llm-pi-ai', config: { providers: { neighbor: { api: 'openai-responses', baseURL: 'http://127.0.0.1:1/v1', models: [{ id: 'neighbor-model' }] } } } },
  { id: 'pshermes-hermes-adapter', config: { localProviderDirectory: provider, modelRegistryDir: registry, cwd: workspace, hermesBinary: process.env.PSHERMES_HERMES_BIN } },
  { id: 'pshermes-session', config: { sessionId: 'session-picker-workspace-seed', cwd: workspace } },
  { id: 'ui-settings-general', config: { welcomeNoticeVersion: '2026-09-28.1' } },
]
await writeFile(patch, JSON.stringify(rows))
const A = `${process.env.PROBE_QUALIFIER}/a`, B = `${process.env.PROBE_QUALIFIER}/b`
await writeFile(join(registry, 'models.yml'), JSON.stringify({ version: 1,
  providers: { pshermes: { baseUrl: process.env.PROBE_URL, api: 'openai-responses', apiKeyEnv: 'FIXTURE_LOCAL_KEY' } },
  models: { [ring ? A : 'a']: { provider: 'pshermes', model: A, capabilities: { input: ['text'], contextWindow: ring ? 100000 : 64000, maxTokens: 2000, reasoning: [] } } },
  defaults: { dsh: ring ? A : 'a', pi: ring ? A : 'a', hermes: ring ? A : 'a' }, runtimes: { dsh: { configFile: patch }, pi: { directory: pi }, hermes: { directory: hermes } },
}))
await writeFile(join(registry, '.env'), `FIXTURE_LOCAL_KEY=${process.env.PROBE_LOCAL}\n`, { mode: 0o600 })
const plan = await prepareModelConfiguration(registry)
const files = [...plan.writes.map(w => w.file), join(registry, 'models.yml'), join(registry, '.env'), join(provider, 'provider.yml')]
assert.ok(files.every(p => resolve(p).startsWith(home + sep)))
await publishModelConfiguration(plan)
const hashes = () => Promise.all(files.map(async p => createHash('sha256').update(await readFile(p)).digest('hex')))
const { key: hostKey } = JSON.parse(await readFile(join(provider, '.pshermes-provider-host.json'), 'utf8'))

const system = Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].flatMap(k => process.env[k] ? [[k, process.env[k]]] : []))
const host = spawn(process.execPath, [dsh, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
  cwd: workspace, env: { ...system, DSH_HOME: dshHome, HERMES_HOME: hermes,
    HERMES_GATEWAY_LOCK_DIR: join(home, 'gateway-locks'),
    PI_CODING_AGENT_DIR: pi, PSHERMES_MODEL_CONFIG_DIR: registry, PI_OFFLINE: '1', HERMES_DISABLE_LAZY_INSTALLS: '1',
    DSH_TELEMETRY_DISABLED: '1', ...(ring ? { PROBE_RING_UI: '1' } : {}), PROBE_TICK: process.env.PROBE_TICK, FIXTURE_TICK_COUNT: join(home, 'tick-count'),
    XDG_STATE_HOME: join(home, 'state'),
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost,::1' },
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
})
const exit = once(host, 'exit')
let log = '', stage = 'Host startup'
for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-50000) })
let browser
try {
  const started = Date.now()
  const deadline = started + 120000
  const loginUrl = /http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/
  while (!loginUrl.test(log)) {
    assert.ok(Date.now() < deadline && host.exitCode === null && !host.signalCode,
      `isolated dsh did not become ready: exit=${host.exitCode} signal=${host.signalCode} elapsed=${Date.now() - started}ms logChars=${log.length}`)
    await delay(100)
  }
  stage = 'open isolated conversation'
  browser = await chromium.launch({ executablePath: chrome, env: system })
  const context = await browser.newContext({ serviceWorkers: 'block' })
  context.setDefaultTimeout(20000)
  const page = await context.newPage()
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  await page.goto(log.match(loginUrl)[0])
  await page.waitForFunction(() => !!window.__ModuleLoader__)

  // Seed after Host publication but before Hermes starts. Keep auxiliary inference and first-use writes out of the measurement.
  const configPath = join(hermes, 'config.yaml')
  const cfg = YAML.parse(await readFile(configPath, 'utf8'))
  cfg.plugins = { enabled: ['fixture-tick'] }
  if (ring) cfg.providers.pshermes.models = { ...cfg.providers.pshermes.models, [A]: { context_length: 100000 } }
  cfg.auxiliary = { ...cfg.auxiliary, title_generation: { enabled: false } }
  cfg.onboarding = { seen: { profile_build_offered: true } }
  await writeFile(configPath, YAML.stringify(cfg))
  const expectedHashes = await hashes()

  await page.keyboard.press('Escape')
  await page.locator('button[aria-label$="新しい会話を開始"]').click()
  await page.getByRole('menuitem', { name: 'Hermes', exact: true }).click()
  const session = page.locator('[data-conversation-session^="session-pshermes-hermes-"]')
  await session.waitFor()
  let idle, idleId
  const conversation = '[data-conversation-session^="session-pshermes-hermes-"]'
  const meter = 'button[aria-haspopup="dialog"]:has(svg circle):has-text("%")'
  const id = await session.getAttribute('data-conversation-session')
  const marker = randomUUID()
  await page.evaluate(value => { window.__pickerProbe = value }, marker)
  const slot = page.locator('[data-slot="conversation.input.model"] button')
  async function openModels() {
    await slot.click()
    await page.getByRole('menuitem', { name: /モデル|Model/i }).first().click()
  }
  async function prompt(input, output) {
    await page.locator('[role="textbox"][data-lexical-editor][contenteditable="true"]').focus()
    await page.keyboard.insertText(input)
    await page.keyboard.press('Enter')
    await page.getByText(output, { exact: true }).last().waitFor({ timeout: 65000 })
  }
  const radio = model => page.locator(`[role="menuitemradio"][title="${model}"]`)
  stage = 'warm A'
  await prompt('first fixture input', 'first fixture reply')
  if (ring) await page.locator(meter).filter({ hasText: /^1%$/ }).waitFor()
  if (ring) {
    stage = 'open a distinct idle conversation'
    idle = await context.newPage()
    await idle.goto(log.match(loginUrl)[0])
    await idle.keyboard.press('Escape')
    await idle.locator('button[aria-label$="新しい会話を開始"]').click()
    await idle.getByRole('menuitem', { name: 'Hermes', exact: true }).click()
    const other = idle.locator(`${conversation}:not([data-conversation-session="${id}"])`)
    await other.waitFor()
    idleId = await other.getAttribute('data-conversation-session')
    assert.notEqual(id, idleId)
    if (breakdown) await writeFile(join(home, 'breakdown-views.json'), JSON.stringify({ active: id, idle: idleId }))
    assert.equal(await session.getAttribute('data-conversation-session'), id)
    assert.equal(await idle.locator(meter).count(), 0)
  }
  assert.deepEqual(await hashes(), expectedHashes)
  if (!ring) {
    await openModels()
    assert.equal(await radio(A).getAttribute('aria-checked'), 'true')
    assert.equal(await radio(B).count(), 0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    stage = 'reopen after upstream-only B addition'
    await writeFile(join(home, 'upstream-add-b'), 'upstream lists B', { flag: 'wx' })
    await openModels()
    assert.equal(await radio(B).getAttribute('aria-checked'), 'false')
    assert.equal(await radio(A).getAttribute('aria-checked'), 'true')
    assert.equal(await radio('neighbor-model').count(), 0)
    assert.deepEqual(await hashes(), expectedHashes)
    stage = 'select and send B'
    await radio(B).click()
    await page.waitForFunction(model => document.querySelector('[data-slot="conversation.input.model"] button')?.getAttribute('aria-label')?.includes(model), B)
  }
  stage = 'tool continuation'
  await prompt('second fixture input', `offline complete ${process.env.PROBE_TICK}`)
  assert.equal(await session.getAttribute('data-conversation-session'), id)
  assert.equal(await page.evaluate(() => window.__pickerProbe), marker)
  assert.equal(host.exitCode, null); assert.equal(host.signalCode, null)
  assert.deepEqual(await hashes(), expectedHashes)
  if (breakdown) {
    stage = 'read actual breakdown at idle checkpoint'
    const until = Date.now() + 20000
    let result
    while (!result) {
      try { result = JSON.parse(await readFile(join(home, 'breakdown-result.json'), 'utf8')) }
      catch (error) { if (error.code !== 'ENOENT' || Date.now() >= until) throw error; await delay(100) }
    }
    assert.ok(!result.error, result.error)
    assert.equal(result.active.max, 100000); assert.ok(result.active.used > 0)
    assert.equal(await idle.locator(conversation).getAttribute('data-conversation-session'), idleId)
    console.log('Hermes context_breakdown:', JSON.stringify(result))
  } else if (ring) {
    stage = 'stock context ring after the tool turn'
    await page.locator(meter).filter({ hasText: /^12%$/ }).waitFor()
    const samples = (await readFile(join(home, 'meter-inputs.jsonl'), 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
    const turn = samples.filter(([sid, number]) => sid === id && number === 2).map(([, , input]) => input)
    assert.deepEqual(turn, [8000, 12000], 'exactly 20000 input tokens billed in the tool turn')
    assert.ok(!samples.some(([sid]) => sid === idleId))
    assert.equal(await idle.locator(conversation).getAttribute('data-conversation-session'), idleId)
    assert.equal(await idle.locator(meter).count(), 0)
  }
  const visible = await page.evaluate(() => [document.body.innerText, ...performance.getEntriesByType('resource').map(r => r.name)].join('\n'))
  assert.ok(![process.env.PROBE_LOCAL, hostKey].some(key => visible.includes(key)))
  console.log(`Hermes: final tool result visible in the same conversation; ${files.length} config hashes unchanged`)
} catch (error) {
  const redact = value => String(value).replaceAll(process.env.PROBE_LOCAL, '[redacted]').replaceAll(hostKey, '[redacted]').replace(/token=\S+/gi, 'token=[private]')
  console.error(`Hermes picker failure at ${stage}: ${redact(error.message)}`)
  if (ring) {
    const lines = await readFile(join(home, 'meter-inputs.jsonl'), 'utf8').catch(() => '')
    for (const line of lines.trim().split(/\r?\n/).filter(Boolean)) {
      const [, turn, input] = JSON.parse(line)
      console.error(`Fixture settlement: turn=${Number(turn)} input=${input === null ? 'unknown' : Number(input)}`)
    }
  }
  const diagnostics = log.split(/\r?\n/).filter(line => /error|warn|failed/i.test(line)).slice(-8).join('\n')
  console.error(`Host diagnostics: ${redact(diagnostics).slice(-1400)}`)
  console.error(`Host log tail: ${redact(log.slice(-2000))}`)
  process.exitCode = 1
} finally {
  try {
    await browser?.close()
  } finally {
    if (host.exitCode === null && !host.signalCode) host.kill()
    await exit
  }
}
