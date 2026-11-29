import assert from 'node:assert/strict'
import { test } from 'node:test'
import { discoverProviderModels } from '../src/model-discovery.js'

const provider = { baseUrl: 'https://x/v1', api: 'openai-completions', apiKeyEnv: 'KEY' }
const catalog = body => async () => ({ ok: true, status: 200, json: async () => body })

test('discovery composes the catalog URL for trailing-slash variants', async () => {
  const seen = []
  const fetch = async (url, init) => { seen.push({ url: String(url), init }); return { ok: true, status: 200, json: async () => ({ data: [] }) } }
  for (const baseUrl of ['https://x/v1', 'https://x/v1/']) {
    await discoverProviderModels({ provider: { ...provider, baseUrl }, apiKey: 'key-1', fetch })
  }
  assert.deepEqual(seen.map(call => call.url), ['https://x/v1/models', 'https://x/v1/models'])
})

test('discovery lists api-key provider models from an OpenAI-shaped catalog', async () => {
  const seen = []
  const fetch = async (url, init) => { seen.push(init); return { ok: true, status: 200, json: async () => ({ data: [{ id: 'm1' }, { id: 'm2' }] }) } }
  const result = await discoverProviderModels({ provider, apiKey: 'key-1', fetch })
  assert.deepEqual(result, { ok: true, candidates: [{ model: 'm1', name: 'm1' }, { model: 'm2', name: 'm2' }] })
  assert.equal(seen[0].headers.authorization, 'Bearer key-1')
})

test('discovery lists chatgpt models filtered by visibility', async () => {
  const seen = []
  const fetch = async (url, init) => { seen.push({ url: String(url), init }); return { ok: true, status: 200, json: async () => ({ models: [
    { slug: 'sol', display_name: 'Sol', visibility: 'list' },
    { slug: 'hidden-model', display_name: 'Hidden', visibility: 'hidden' },
  ] }) } }
  const chatgpt = { baseUrl: 'https://ignored.invalid/v2', api: 'openai-responses', auth: 'chatgpt' }
  const result = await discoverProviderModels({ provider: chatgpt, accessToken: 'token-1', fetch })
  assert.deepEqual(result, { ok: true, candidates: [{ model: 'sol', name: 'Sol' }] })
  assert.equal(seen[0].url, 'https://api.openai.com/v1/models')
  assert.equal(seen[0].init.headers.authorization, 'Bearer token-1')
})

test('a model advertising no chat protocol keeps an empty endpoint list', async () => {
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ data: [
    { id: 'embed-1', supported_endpoints: ['/v1/embeddings'] },
    { id: 'both', supported_endpoints: ['/v1/responses', '/v1/chat/completions'] },
    { id: 'silent' },
  ] }) })
  const result = await discoverProviderModels({ provider, apiKey: 'key-1', fetch })
  // An explicit empty list is a statement ("not speakable"), while an absent one leaves the
  // caller free to default to chat; the two must not collapse into each other.
  assert.deepEqual(result.candidates, [{ model: 'embed-1', name: 'embed-1', endpoints: [] },
    { model: 'both', name: 'both', endpoints: ['/v1/responses', '/v1/chat/completions'] },
    { model: 'silent', name: 'silent' }])
})

test('discovery refuses a catalog that echoes the supplied credential', async () => {
  const apiKey = 'sk-live-credential-9f3'
  const keyed = await discoverProviderModels({ provider, apiKey,
    fetch: catalog({ data: [{ id: 'm1' }, { id: `echo-${apiKey}` }] }) })
  assert.deepEqual(keyed, { ok: false, reason: 'invalid-catalog' })
  assert.equal(JSON.stringify(keyed).includes(apiKey), false)
  const accessToken = 'siwc-access-token-77c'
  const chatgpt = { baseUrl: 'https://ignored.invalid/v2', api: 'openai-responses', auth: 'chatgpt' }
  const tokened = await discoverProviderModels({ provider: chatgpt, accessToken,
    fetch: catalog({ models: [{ slug: 'sol', display_name: `Sol ${accessToken}`, visibility: 'list' }] }) })
  assert.deepEqual(tokened, { ok: false, reason: 'invalid-catalog' })
  assert.equal(JSON.stringify(tokened).includes(accessToken), false)
})

test('discovery requires a usable display name only for listed chatgpt models', async () => {
  const chatgpt = { baseUrl: 'https://ignored.invalid/v2', api: 'openai-responses', auth: 'chatgpt' }
  const hidden = await discoverProviderModels({ provider: chatgpt, accessToken: 'token-1',
    fetch: catalog({ models: [{ slug: 'hidden-model', visibility: 'hidden' }, { slug: 'sol', display_name: 'Sol', visibility: 'list' }] }) })
  assert.deepEqual(hidden, { ok: true, candidates: [{ model: 'sol', name: 'Sol' }] })
  for (const displayName of [undefined, '', 42]) {
    const listed = await discoverProviderModels({ provider: chatgpt, accessToken: 'token-1',
      fetch: catalog({ models: [{ slug: 'sol', display_name: displayName, visibility: 'list' }] }) })
    assert.deepEqual(listed, { ok: false, reason: 'invalid-catalog' })
  }
})

test('discovery maps upstream auth failures to an unauthorized result', async () => {
  for (const status of [401, 403]) {
    const fetch = async () => ({ ok: false, status, json: async () => ({ error: 'upstream-rejected-key-1' }) })
    const result = await discoverProviderModels({ provider, apiKey: 'key-1', fetch })
    assert.deepEqual(result, { ok: false, reason: 'unauthorized' })
    assert.equal(JSON.stringify(result).includes('upstream-rejected-key-1'), false)
  }
})

test('discovery refuses non-OpenAI-shaped catalog responses without echoing them', async () => {
  const html = async () => new Response('<html><body>not-a-catalog-secret-body</body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
  const result = await discoverProviderModels({ provider, apiKey: 'key-1', fetch: html })
  assert.deepEqual(result, { ok: false, reason: 'invalid-catalog' })
  assert.equal(JSON.stringify(result).includes('not-a-catalog-secret-body'), false)
  assert.deepEqual(await discoverProviderModels({ provider, apiKey: 'key-1', fetch: catalog({ data: 'not-a-list' }) }),
    { ok: false, reason: 'invalid-catalog' })
})

test('discovery maps network failures to unreachable', async () => {
  const fetch = async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' }) }
  assert.deepEqual(await discoverProviderModels({ provider, apiKey: 'key-1', fetch }), { ok: false, reason: 'unreachable' })
  const upstream = async () => ({ ok: false, status: 500, json: async () => ({ error: 'upstream-internal' }) })
  assert.deepEqual(await discoverProviderModels({ provider, apiKey: 'key-1', fetch: upstream }), { ok: false, reason: 'unreachable' })
})

test('discovery refuses a catalog that echoes either supplied credential', async () => {
  // The API-key request carries the key, but an echoed access token must not slip through either.
  const a = await discoverProviderModels({ provider: { baseUrl: 'https://x/v1', api: 'openai-completions' },
    apiKey: 'key-xyz', accessToken: 'tok-abc',
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'tok-abc' }] }), { status: 200 }) })
  assert.deepEqual(a, { ok: false, reason: 'invalid-catalog' })
  const b = await discoverProviderModels({ provider: { auth: 'chatgpt' }, apiKey: 'key-xyz', accessToken: 'tok-abc',
    fetch: async () => new Response(JSON.stringify({ models: [{ slug: 'sol', display_name: 'Sol', visibility: 'list', extra: 'key-xyz' }] }), { status: 200 }) })
  assert.equal(b.ok, true, 'an unused extra field is not an outgoing candidate field')
})

test('discovery refuses a broken chatgpt catalog entry, not an empty one', async () => {
  const result = await discoverProviderModels({ provider: { auth: 'chatgpt' }, accessToken: 'tok',
    fetch: async () => new Response(JSON.stringify({ models: [null] }), { status: 200 }) })
  assert.deepEqual(result, { ok: false, reason: 'invalid-catalog' })
})

test('discovery skips an empty slug in an otherwise well-formed listed chatgpt catalog', async () => {
  const chatgpt = { baseUrl: 'https://ignored.invalid/v2', api: 'openai-responses', auth: 'chatgpt' }
  const result = await discoverProviderModels({ provider: chatgpt, accessToken: 'token-1',
    fetch: catalog({ models: [{ slug: 'sol', display_name: 'Sol', visibility: 'list' },
      { slug: '', display_name: 'Blank', visibility: 'list' }] }) })
  // The row reaches the caller so the route can count it skipped; one empty slug must not
  // reject the whole catalog the way a malformed row does.
  assert.deepEqual(result, { ok: true, candidates: [{ model: 'sol', name: 'Sol' }, { model: '', name: 'Blank' }] })
})

test('discovery skips an empty id in an otherwise well-formed OpenAI-shaped catalog', async () => {
  const result = await discoverProviderModels({ provider, apiKey: 'key-1',
    fetch: catalog({ data: [{ id: 'm1' }, { id: '' }] }) })
  assert.deepEqual(result, { ok: true, candidates: [{ model: 'm1', name: 'm1' }, { model: '', name: '' }] })
})

test('discovery still refuses a non-string identifier as a malformed catalog', async () => {
  const chatgpt = { baseUrl: 'https://ignored.invalid/v2', api: 'openai-responses', auth: 'chatgpt' }
  for (const slug of [undefined, null, 42]) {
    const listed = await discoverProviderModels({ provider: chatgpt, accessToken: 'token-1',
      fetch: catalog({ models: [{ slug, display_name: 'Sol', visibility: 'list' }] }) })
    assert.deepEqual(listed, { ok: false, reason: 'invalid-catalog' }, String(slug))
  }
  for (const id of [undefined, null, 42]) {
    const shaped = await discoverProviderModels({ provider, apiKey: 'key-1', fetch: catalog({ data: [{ id }] }) })
    assert.deepEqual(shaped, { ok: false, reason: 'invalid-catalog' }, String(id))
  }
})
