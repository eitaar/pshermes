import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

async function client(fetch) {
  let entry
  let registration
  const opened = []
  let refreshes = 0
  const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
  runInNewContext(source, { window: { __ModuleLoader__: { load: value => { entry = value } } }, fetch, AbortSignal, console })
  const plugin = entry.factory(() => ({}))
  plugin.apply({
    slots: { inject: (_name, factory) => factory(), register: options => { registration = options } },
    sessions: { async refresh() { refreshes++ } },
    uiWorkspace: { openSession: id => opened.push(id) },
  })
  return { registration, opened, refreshes: () => refreshes, create: registration.inject().onCreate }
}

test('new Hermes action uses the owner endpoint and opens its fresh view through native navigation', async () => {
  const requests = []
  const h = await client(async (url, options) => {
    requests.push({ url, options })
    return Response.json({ sessionId: 'session-hermes-new' }, { status: 201 })
  })
  assert.equal(h.registration.name, 'sidebar.footer.action')
  await h.create('workspace-a')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/pshermes/hermes/sessions')
  assert.deepEqual(JSON.parse(requests[0].options.body), { workspaceId: 'workspace-a' })
  assert.equal(h.refreshes(), 1)
  assert.deepEqual(h.opened, ['session-hermes-new'])
})

test('a refused creation is surfaced without changing the selection or retrying', async () => {
  let requests = 0
  const h = await client(async () => { requests++; return Response.json({ error: 'Unavailable' }, { status: 503 }) })
  await assert.rejects(h.create(), /Unavailable/)
  assert.equal(requests, 1)
  assert.equal(h.refreshes(), 0)
  assert.deepEqual(h.opened, [])
})
