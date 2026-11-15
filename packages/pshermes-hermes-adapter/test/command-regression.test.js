import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { mountRuntimeCommands } from '../src/runtime-commands.js'
import { connectPi } from '../src/pi-rpc.js'

test('Hermes host catalog cannot collide with stock /model and /file client contributions', async () => {
  const definitions = []
  const agentCtx = { plugin(plugin) {
    plugin.apply({ commands: { register(definition) { definitions.push(definition); return () => {} } } })
    return { dispose() {} }
  } }
  const calls = []
  const mounted = await mountRuntimeCommands({ get: () => ({ list: () => [] }) }, agentCtx, {
    label: 'Hermes', agent: {}, list: async () => [{ name: 'model', description: 'Native model' }, { name: 'file' }, { name: 'status' }],
    run: async (...args) => { calls.push(args); return 'native result' },
  })
  await mounted.refresh()
  assert.ok(!definitions.some(d => ['model', 'file'].includes(d.name)), 'dsh rejects the entire command popup on a client contribution collision')
  assert.ok(definitions.some(d => d.name === 'hermes-model'))
  assert.equal(definitions.find(d => d.name === 'status').input.hint, '[arguments]')
  await definitions.find(d => d.name === 'hermes-model').handler({ rawInput: ' list' })
  assert.deepEqual(calls[0].slice(0, 2), ['model', ' list'])
  await mounted.dispose()
})

test('Pi transport forwards notifications, widgets and status instead of silently discarding command output', () => {
  const child = new EventEmitter()
  child.stdout = new PassThrough(); child.stderr = new PassThrough()
  child.stdin = new Writable({ write(_data, _encoding, callback) { callback() } })
  child.kill = () => child.emit('exit', 1)
  const ui = []
  connectPi(child, { onUI: request => ui.push(request) })
  for (const method of ['notify', 'setWidget', 'setStatus', 'select']) {
    child.stdout.write(JSON.stringify({ type: 'extension_ui_request', id: method, method, message: 'Native command output' }) + '\n')
  }
  assert.deepEqual(ui.map(request => request.method), ['notify', 'setWidget', 'setStatus', 'select'])
  child.emit('exit', 0)
})

test('refresh does not resurrect disposed command registrations after a late catalog response', async () => {
  let resolve
  const definitions = []
  const mounted = await mountRuntimeCommands({ get: () => ({ list: () => [] }) }, {
    plugin(plugin) {
      plugin.apply({ commands: { register(d) { definitions.push(d); return () => {} } } })
      return { dispose() {} }
    },
  }, { label: 'Pi', agent: {}, list: () => new Promise(r => { resolve = r }), run: async () => '' })
  const refresh = mounted.refresh()
  await mounted.dispose()
  resolve([{ name: 'late' }])
  await refresh
  assert.deepEqual(definitions, [])
})

test('Pi transport forwards the context observer report instead of dropping it', () => {
  const child = new EventEmitter()
  child.stdout = new PassThrough(); child.stderr = new PassThrough()
  child.stdin = new Writable({ write(_data, _encoding, callback) { callback() } })
  child.kill = () => child.emit('exit', 1)
  const reports = []
  connectPi(child, { onContext: report => reports.push(report) })
  child.emit('message', { type: 'pshermes/pi-context', systemPrompt: 'You are Pi.', toolNames: ['read'] })
  // An unknown or auth-only message must not be mistaken for context.
  child.emit('message', { type: 'pshermes/siwc-ready', provider: 'openai' })
  assert.equal(reports.length, 1)
  assert.equal(reports[0].systemPrompt, 'You are Pi.')
  child.emit('exit', 0)
})
