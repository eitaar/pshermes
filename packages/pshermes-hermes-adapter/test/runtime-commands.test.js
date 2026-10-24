import assert from 'node:assert/strict'
import test from 'node:test'
import { hermesCommands, mountRuntimeCommands, piCommands } from '../src/runtime-commands.js'

const hermesCatalog = {
  pairs: [['/status', 'Show status'], ['/model', 'Switch model'], ['/nonsense name', 'bad'], ['/x' ]],
  sub: { '/model': ['set', 'list'] },
  skills: { '/caveman': { usage: 1 } },
}

const fakeAgentCtx = () => {
  const registered = []
  const agentCtx = {
    plugin(options) {
      options.apply({ commands: { register: definition => { registered.push(definition); return () => { registered.splice(registered.indexOf(definition), 1) } } } })
      return { dispose: async () => { registered.length = 0 } }
    },
  }
  return { agentCtx, registered }
}

test('the Hermes catalog keeps slash commands, their subcommands and drops skill entries', () => {
  // Rendering keeps names the registry will reject; NAME validation happens at registration.
  assert.deepEqual(hermesCommands(hermesCatalog), [
    { name: 'status', description: 'Show status' },
    { name: 'model', description: 'Switch model', hint: '<set|list>' },
    { name: 'nonsense name', description: 'bad' },
    { name: 'x', description: '' },
  ])
  assert.deepEqual(hermesCommands(undefined), [])
})

test('the Pi catalog drops its skill commands and tolerates both reply shapes', () => {
  const commands = [
    { name: 'fix-tests', description: 'Fix failing tests', source: 'prompt' },
    { name: 'ship', source: 'extension' },
    { name: 'skill:pdf', description: 'A skill', source: 'skill' },
  ]
  assert.deepEqual(piCommands({ commands }), [
    { name: 'fix-tests', description: 'Fix failing tests' },
    { name: 'ship', description: '' },
  ])
  assert.deepEqual(piCommands(commands).length, 2)
  assert.deepEqual(piCommands(undefined), [])
})

test('runtime commands register in the Agent scope, alias dsh names and run through the runtime', async () => {
  const { agentCtx, registered } = fakeAgentCtx()
  const calls = []
  const ctx = { get: name => name === 'commands' ? { list: () => [{ name: 'export' }] } : undefined }
  const mounted = await mountRuntimeCommands(ctx, agentCtx, {
    agent: { id: 'session-1' },
    label: 'Hermes',
    list: async () => [{ name: 'status', description: 'Show status' }, { name: 'export', description: 'runtime export' }],
    run: async (name, rawInput) => { calls.push([name, rawInput]); return 'ok output' },
  })
  assert.deepEqual(await mounted.refresh(), { added: 2 })
  assert.deepEqual(registered.map(entry => entry.name), ['status', 'hermes-export'])
  assert.equal(registered[0].definitionId, undefined)
  const result = await registered[0].handler({ rawInput: ' now', signal: undefined })
  assert.deepEqual(calls, [['status', ' now']])
  assert.deepEqual(result, { kind: 'success', text: 'ok output' })
  await mounted.dispose()
  assert.deepEqual(registered, [])
})

test('a failing runtime command reports an error result instead of throwing into the UI', async () => {
  const { agentCtx, registered } = fakeAgentCtx()
  const mounted = await mountRuntimeCommands({ get: () => ({ list: () => [] }) }, agentCtx, {
    agent: {},
    list: async () => [{ name: 'model', hint: '<name>' }],
    run: async () => { throw new Error('Hermes is busy') },
  })
  await mounted.refresh()
  assert.equal(registered[0].input.hint, '<name>')
  assert.equal(registered[0].description, 'the runtime command /model')
  assert.deepEqual(await registered[0].handler({ rawInput: '' }), { kind: 'error', text: '/model: Hermes is busy' })
  await mounted.dispose()
})

test('refresh adds only new names, and an unreadable catalog leaves the menu intact', async () => {
  const { agentCtx, registered } = fakeAgentCtx()
  let entries = [{ name: 'status' }]
  const mounted = await mountRuntimeCommands({ get: () => ({ list: () => [] }) }, agentCtx, {
    agent: {},
    list: async () => entries,
    run: async () => 'done',
  })
  assert.deepEqual(await mounted.refresh(), { added: 1 })
  assert.deepEqual(await mounted.refresh(), { added: 0 })
  entries = [{ name: 'status' }, { name: 'goal' }]
  assert.deepEqual(await mounted.refresh(), { added: 1 })
  entries = undefined
  assert.deepEqual(await mounted.refresh(), { added: 0 })
  const failures = []
  const guarded = await mountRuntimeCommands({ get: () => ({ list: () => [] }) }, fakeAgentCtx().agentCtx, {
    agent: {},
    list: async () => { throw new Error('gateway down') },
    run: async () => 'done',
    log: message => failures.push(message),
  })
  assert.deepEqual(await guarded.refresh(), { added: 0 })
  assert.deepEqual(failures, ['could not read the runtime commands: gateway down'])
  assert.deepEqual(registered.map(entry => entry.name), ['status', 'goal'])
  await mounted.dispose()
  await guarded.dispose()
})

test('no registration happens without a command registry', async () => {
  assert.equal(await mountRuntimeCommands({ get: () => undefined }, fakeAgentCtx().agentCtx,
    { list: async () => [], run: async () => '' }), undefined)
  assert.equal(await mountRuntimeCommands({}, fakeAgentCtx().agentCtx, { list: async () => [], run: async () => '' }), undefined)
  assert.equal(await mountRuntimeCommands({ get: () => ({}) }, undefined, { list: async () => [], run: async () => '' }), undefined)
})
