import assert from 'node:assert/strict'
import {execFileSync, spawn} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync, symlinkSync, cpSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join, resolve, basename} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {mountAgent} from '../src/agent.js'
import {createPiRuntime} from '../src/pi-runtime.js'
import {startPi} from '../src/pi-rpc.js'
import {openMappings} from '../src/mapping.js'
import {openChangeStore} from '../src/pi-changes-store.js'
import {createPiChanges} from '../src/pi-changes-service.js'
import {installConversations} from '../src/conversations.js'
import {installModelRouting} from '../src/model-routing.js'

export const inject = ['sessions', 'agents', 'sessionQuery', 'storageDomain', 'pshermesSessions',
  'sessionPersistence', 'workspaceRegistry', 'connection', 'sessionController']
const source = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const marker = 'pshermes-disposable-offline-change-matrix'
function isolated(root) {
  assert.equal(dirname(resolve(root)), resolve(tmpdir()), 'Only an explicitly created scratch root is allowed')
  assert(basename(root).startsWith('pshermes-change-web-'))
  assert.equal(readFileSync(join(root, 'fixture-marker'), 'utf8'), marker)
}

// Real Pi/runtime/storage/provider/bridge/routes/client; only the provider and
// filesystem fault injection come from the existing offline companion extension.
export async function apply(ctx, config) {
  isolated(config.root)
  assert.equal(resolve(process.env.DSH_HOME), resolve(config.root))
  const mappings = await openMappings(ctx, 'pi')
  const store = await openChangeStore(ctx)
  ctx.effect(() => () => mappings.close(), 'matrix.maps')
  ctx.effect(() => () => store.close(), 'matrix.changes')
  const native = ctx.get('pshermesNativeChanges')
  assert(native, 'The real native changes bridge must be active')
  const changes = createPiChanges({store, native})
  assert.equal(ctx.get('workspaceChanges'), undefined)
  ctx.provide('workspaceChanges', changes)
  const handles = new Map()
  const options = {sessionId: 'session-pshermes-change-root', cwd: join(config.root, 'workspace'),
    pi: {cliPath: join(config.root, 'pi-wrapper.mjs')},
    modelRoutes: {scripted: {harness: 'pi', provider: 'pshermes-file-fixture', reasoningEfforts: ['off']}}}
  const pi = await installConversations(ctx, options, {harness: 'pi', mappings,
    mount: async value => {
      const handle = await mountAgent(ctx, value, {mappings, createRuntime: createPiRuntime, lazyStart: true,
        label: 'Pi', changes, skillCatalog: false,
        startPi: async options => {
          const rpc = await startPi(options)
          await rpc.request('set_auto_compaction', {enabled: false})
          return rpc
        }})
      handles.set(value.sessionId, handle)
      return handle
    },
    readSettings: id => handles.get(id)?.readSettings(),
    discard: id => handles.get(id)?.discard(),
    respondUI: (id, input) => handles.get(id)?.respondUI(input),
  })
  await installConversations(ctx, options, {mappings: {views: () => []},
    mount: async () => {throw new Error('Hermes is not part of this fixture')}, readSettings: () => undefined})
  installModelRouting(ctx, options, {createPi: pi.create,
    createHermes: () => {throw new Error('Hermes is not part of this fixture')}})
  ctx.effect(() => ctx.connection.fetch.register({path: '/api/change-fixture/state', methods: ['GET'], requestBody: 'buffered',
    async fetch() {
      const views = await Promise.all([...handles].map(async ([id, handle]) => {
        const {events} = await ctx.sessionQuery.readSession(id)
        return {id, status: handle.agent.status, mapping: mappings.get(id),
          events: events.filter(e => ['tool/result', 'workspace/changes', 'turn/close'].includes(e.type))
            .map(e => ({...e, data: e.type === 'tool/result' ? {...e.data,
              message: {...e.data.message, content: e.data.message.content.map(c => c.type === 'text' ? {...c, text: c.text.slice(0, 1500)} : c)}} : e.data}))}
      }))
      return Response.json({fixture: marker, root: config.root, views})
    },
  }), 'matrix.state')
}

async function main() {
  try {
  const [mode, argument] = process.argv.slice(2)
  const dsh = process.env.PSHERMES_DSH_ENTRY
  assert(dsh, 'Set PSHERMES_DSH_ENTRY to the installed dsh bin.js')
  let root = argument
  if (mode === 'setup') {
    const cli = process.env.PSHERMES_PI_CLI
    assert(cli, 'Set PSHERMES_PI_CLI to the pinned Pi bundle CLI')
    root = mkdtempSync(join(tmpdir(), 'pshermes-change-web-'))
    writeFileSync(join(root, 'fixture-marker'), marker)
    for (const dir of ['workspace', 'agent', 'native-sessions', 'outside-dir', 'profiles/matrix'])mkdirSync(join(root, dir), {recursive: true})
    const workspace = join(root, 'workspace')
    writeFileSync(join(workspace, 'binary.txt'), Buffer.from([65, 0, 66]))
    writeFileSync(join(workspace, 'invalid.txt'), Buffer.from([0xc3, 0x28]))
    writeFileSync(join(workspace, 'large.txt'), 'x'.repeat(1024 * 1024 + 1))
    writeFileSync(join(workspace, 'capture-io.txt'), 'before\n')
    mkdirSync(join(workspace, 'directory'))
    symlinkSync(join(root, 'outside-dir'), join(workspace, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    writeFileSync(join(root, 'pi-wrapper.mjs'), `process.env.PI_CODING_AGENT_DIR=${JSON.stringify(join(root, 'agent'))};
process.env.PI_OFFLINE='1';process.env.PI_TELEMETRY='0';process.env.PI_SKIP_VERSION_CHECK='1';
process.argv=[process.execPath,${JSON.stringify(cli)},...process.argv.slice(2),'--offline','--no-extensions','--extension',${JSON.stringify(join(source, 'fixtures/pi-change-fixture.js'))},'--no-skills','--no-context-files','--no-prompt-templates','--no-mcp','--session-dir',${JSON.stringify(join(root, 'native-sessions'))}];
await import(${JSON.stringify(pathToFileURL(cli).href)});
`)
    const adapter = join(root, 'adapter-fixture')
    cpSync(source, adapter, {recursive: true})
    writeFileSync(join(adapter, 'src/index.js'), `export {inject, apply} from ${JSON.stringify(pathToFileURL(fileURLToPath(import.meta.url)).href)};\n`)
    const dependencies = Object.fromEntries([['session', 'pshermes-session'], ['prompt-router', 'pshermes-prompt-router'], ['hermes-adapter', 'pshermes-hermes-adapter']]
      .map(([name, dir]) => ['@pshermes/' + name, 'file:' + join(dirname(source), dir).replaceAll('\\', '/')]))
    dependencies['@pshermes/hermes-adapter'] = 'file:' + adapter.replaceAll('\\', '/')
    const profile = join(root, 'profiles/matrix')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({name: 'pshermes-change-matrix', private: true,
      dsh: {profile: {bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...Object.keys(dependencies)]}}, dependencies}, null, 2))
    writeFileSync(join(profile, 'cordis.patch.yml'), `- id: pshermes-hermes-adapter
  config:
    root: ${JSON.stringify(root)}
- id: pshermes-session
  config:
    sessionId: session-pshermes-change-root
    cwd: ${JSON.stringify(workspace)}
    agentPreset: pshermes-hermes-owned
- id: ui-settings-general
  config:
    welcomeNoticeVersion: 2026-09-28.1
`)
    execFileSync(process.execPath, [dsh, 'plugin', '--profile', 'matrix', 'add', '--offline', '--ignore-scripts', dependencies['@pshermes/hermes-adapter']],
      {env: {...process.env, DSH_HOME: root}, stdio: 'pipe', timeout: 60_000})
    console.log(JSON.stringify({root, readyToStart: true}))
    return
  }
  isolated(root)
  const path = join(root, 'owner.json')
  if (mode === 'start') {
    if (existsSync(path)) {
      const previous = JSON.parse(readFileSync(path))
      let alive = true; try {process.kill(previous.pid, 0)} catch {alive = false}
      assert(!alive, 'Recorded Host is still alive; never launch another')
    }
    const logfile = join(root, `host-${Date.now()}.private.log`)
    const fd = openSync(logfile, 'wx')
    const child = spawn(process.execPath, [dsh, '--profile', 'matrix', '--port', '0', '--no-open'], {
      cwd: join(root, 'workspace'), env: {...process.env, DSH_HOME: root},
      detached: true, windowsHide: true, stdio: ['ignore', fd, fd],
    }); child.unref()
    writeFileSync(path, JSON.stringify({root, pid: child.pid, logfile}, null, 2))
    console.log(JSON.stringify({root, pid: child.pid, logfile}))
  } else if (mode === 'stop') {
    const owner = JSON.parse(readFileSync(path))
    const login = [...readFileSync(owner.logfile, 'utf8').matchAll(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/g)].at(-1)?.[0]
    assert(login, 'Inspect current Host before cleanup')
    const auth = await fetch(login, {redirect: 'manual'})
    const cookie = auth.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const state = await fetch(new URL(login).origin + '/api/change-fixture/state', {headers: {cookie}}).then(r => r.json())
    assert.equal(state.fixture, marker); assert.equal(resolve(state.root), resolve(root))
    assert(state.views.every(v => v.status !== 'running'), 'Do not stop an active fixture turn')
    execFileSync('taskkill', ['/PID', String(owner.pid), '/T', '/F'], {stdio: 'pipe'})
    for (let i = 0; i < 50; i++) {let alive = true; try {process.kill(owner.pid, 0)} catch {alive = false} if (!alive) break; await delay(100)}
    assert.throws(() => process.kill(owner.pid, 0))
    console.log(JSON.stringify({root, stoppedPid: owner.pid}))
  } else throw new Error('Use setup, start ROOT or stop ROOT')
  } catch (error) {
    console.error('Fixture stopped without retry:', error.message)
    process.exitCode = 1
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))await main()
