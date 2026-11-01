// Fixture-only native Codex Provider. No owner grant, refresh handler or live HTTP.
import fs from 'node:fs'
import net from 'node:net'
import tls from 'node:tls'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

export default async function (pi) {
  const root = process.env.CODEX_CONTRACT_ROOT
  const statsPath = join(root, 'pi-stats.json')
  let stats
  try { stats = JSON.parse(fs.readFileSync(statsPath, 'utf8')) }
  catch { stats = { requests: [], nativeRefreshes: 0, forbidden: 0 } }
  const save = () => fs.writeFileSync(statsPath, JSON.stringify(stats))
  const deny = () => { stats.forbidden++; save(); throw new Error('fixture native network forbidden') }
  net.connect = net.createConnection = tls.connect = deny
  net.Socket.prototype.connect = deny
  const nativeRead = fs.readFileSync
  fs.readFileSync = function (path, ...args) {
    const file = String(path)
    if (/(?:^|[/\\])(?:auth|settings|models|oauth)\.json$|(?:^|[/\\])\.env$/.test(file)
      && !resolve(file).toLowerCase().startsWith(resolve(root).toLowerCase() + '\\')
      && !resolve(file).startsWith(resolve(root) + '/')) {
      stats.forbidden++; save(); throw new Error('fixture owner-secret read forbidden')
    }
    return nativeRead.call(this, path, ...args)
  }
  const readAccess = () => {
    try { return JSON.parse(fs.readFileSync(join(root, 'access.json'), 'utf8')).access }
    catch { throw new Error('fixture access snapshot unavailable') }
  }
  const nativeForbidden = async () => { stats.nativeRefreshes++; save(); throw new Error('native refresh forbidden') }
  const piRoot = dirname(dirname(dirname(process.env.PSHERMES_PI_CLI)))
  const { openaiCodexProvider } = await import(pathToFileURL(join(dirname(piRoot), 'pi-ai/dist/providers/openai-codex.js')))
  const base = openaiCodexProvider()
  globalThis.fetch = async (url, options) => {
    if (String(url) !== 'https://chatgpt.com/backend-api/codex/responses') return deny()
    const headers = new Headers(options.headers)
    let body
    try { body = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(options.body).toString() : options.body) }
    catch { throw new Error('native Codex request body invalid') }
    stats.requests.push({ bearerMatches: headers.get('authorization') === 'Bearer ' + readAccess(),
      accountMatches: headers.get('chatgpt-account-id') === 'fixture-account',
      model: body.model, reasoning: body.reasoning?.effort,
      messages: body.input.filter(item => ['user', 'assistant'].includes(item.role)).map(item => ({
        role: item.role, text: typeof item.content === 'string' ? item.content
          : item.content.filter(part => typeof part.text === 'string').map(part => part.text).join(''),
      })) })
    save()
    const item = { type: 'message', id: `msg_fixture_${stats.requests.length}`, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: `offline RPC complete ${stats.requests.length}`, annotations: [] }] }
    const response = { id: `resp_fixture_${stats.requests.length}`, status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
    const events = [{ type: 'response.created', response: { id: response.id } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }]
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } })
  }
  pi.registerProvider({ ...base, auth: {
    oauth: { ...base.auth.oauth, login: nativeForbidden, refresh: nativeForbidden },
    apiKey: { name: 'pshermes-fixture', check: async () => ({ type: 'oauth', source: 'pshermes' }),
      resolve: async () => ({ source: 'pshermes', auth: { apiKey: readAccess() } }) },
  }, streamSimple: (model, context, options) => base.streamSimple(model, context, { ...options, transport: 'sse', maxRetries: 0 }) })
  save()
}
