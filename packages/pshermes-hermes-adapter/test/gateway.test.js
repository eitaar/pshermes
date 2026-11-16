import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { connectGateway } from '../src/gateway.js'

async function gateway(t, handleRequest) {
  const server = createServer(handleRequest)
  let socket
  server.on('upgrade', (request, peer) => {
    socket = peer
    const accept = createHash('sha1')
      .update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')
    peer.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: hermes-gateway-v1\r\n\r\n`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { socket?.destroy(); server.close() })
  const client = await connectGateway({ port: server.address().port, token: 'test-only' })
  t.after(() => client.close())
  return { client, get socket() { return socket } }
}

function frame(payload) {
  const body = Buffer.from(JSON.stringify(payload))
  const header = Buffer.alloc(4)
  header[0] = 0x81
  header[1] = 126
  header.writeUInt16BE(body.length, 2)
  return Buffer.concat([header, body])
}

test('gateway reads hidden canonical rows from the authenticated native export', async t => {
  const messages = [
    { id: 1, session_id: 'native', active: 1, role: 'user', content: 'hello' },
    { id: 2, session_id: 'native', active: 1, role: 'user', content: '[System: model switched]' },
  ]
  const { client } = await gateway(t, (request, response) => {
    assert.equal(request.url, '/api/sessions/native/export')
    assert.equal(request.headers['x-hermes-session-token'], 'test-only')
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ id: 'native', parent_session_id: null, messages }))
  })
  assert.deepEqual(await client.readCanonicalHistory('native', 2), { count: 2, messages })
})

test('canonical export refuses wrong identity, missing rows, lineage, corrupt rows and unsafe HTTP responses', async t => {
  const row = { id: 1, session_id: 'native', active: 1, role: 'user', content: 'hello' }
  const valid = { id: 'native', messages: [row] }
  let answer, leaks = 0
  const { client } = await gateway(t, (request, response) => {
    if (request.url === '/leak') { leaks++; response.end('{}'); return }
    if (answer.status) response.writeHead(answer.status, answer.headers)
    response.end(answer.body ?? JSON.stringify(answer.data))
  })
  for (const data of [
    { ...valid, id: 'another-session' }, { ...valid, messages: [] },
    { ...valid, parent_session_id: 'ancestor' },
    { ...valid, messages: [row, row] },
    { ...valid, messages: [{ ...row, session_id: 'another-session' }] },
    { ...valid, messages: [{ ...row, active: undefined }] },
  ]) {
    answer = { data }
    await assert.rejects(client.readCanonicalHistory('native', 1), /canonical history/)
  }
  answer = { status: 404, body: 'private transcript must not appear in an error' }
  await assert.rejects(client.readCanonicalHistory('native', 1), /export failed \(404\)/)
  answer = { status: 302, headers: { location: '/leak' }, body: '' }
  await assert.rejects(client.readCanonicalHistory('native', 1))
  assert.equal(leaks, 0, 'never follow a redirect carrying the Gateway token')
  answer = { body: '{"secret":"must-not-print" broken' }
  await assert.rejects(client.readCanonicalHistory('native', 1), error => {
    assert.equal(error.message, 'Hermes canonical history export is not valid JSON')
    return true
  })
  answer = { body: 'x'.repeat(16 * 1024 * 1024 + 1) }
  await assert.rejects(client.readCanonicalHistory('native', 1), /exceeds 16 MiB/)
})

test('gateway keeps the event session identity and unsubscribes before the next frame', async t => {
  const { client, socket } = await gateway(t)
  const received = []
  const done = Promise.withResolvers()
  const dispose = client.onEvent((type, payload, sessionId) => {
    received.push({ type, payload, sessionId })
    dispose()
    done.resolve()
  })
  const event = { method: 'event', params: { type: 'message.delta', session_id: 'native-1', payload: { text: 'hello' } } }
  socket.write(Buffer.concat([frame(event), frame(event)]))
  await done.promise
  assert.deepEqual(received, [{ type: 'message.delta', payload: { text: 'hello' }, sessionId: 'native-1' }])
})

test('settings and turn subscribers coexist and dispose independently', async t => {
  const { client, socket } = await gateway(t)
  const settings = []
  const stream = []
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const stopSettings = client.onEvent(type => settings.push(type))
  const stopStream = client.onEvent(type => {
    stream.push(type)
    if (stream.length === 1) first.resolve()
    else second.resolve()
  })
  const event = { method: 'event', params: { type: 'session.info', session_id: 'native', payload: { model: 'native-model' } } }
  socket.write(frame(event))
  await first.promise
  assert.deepEqual(settings, ['session.info'])
  stopSettings()
  socket.write(frame(event))
  await second.promise
  assert.deepEqual(settings, ['session.info'])
  assert.deepEqual(stream, ['session.info', 'session.info'])
  stopStream()
})

test('socket loss notifies a stream even after prompt.submit was acknowledged', async t => {
  const { client, socket } = await gateway(t)
  const failure = Promise.withResolvers()
  client.onEvent((type, payload) => { if (type === 'error') failure.resolve(payload.message) })
  socket.destroy()
  assert.match(await failure.promise, /closed the socket/)
})

test('explicit close rejects outstanding RPC requests instead of leaving them pending', async t => {
  const { client } = await gateway(t)
  const pending = client.request('test.pending', {})
  const rejected = assert.rejects(pending, /client closed/)
  client.close()
  await rejected
})

// The client masks every frame it writes: byte 1 carries the mask bit, then four mask bytes.
function unmask(raw) {
  const opcode = raw[0] & 0x0f
  let length = raw[1] & 0x7f
  let offset = 2
  if (length === 126) { length = raw.readUInt16BE(2); offset = 4 }
  else if (length === 127) { length = Number(raw.readBigUInt64BE(2)); offset = 10 }
  const mask = raw.subarray(offset, offset + 4)
  const body = Buffer.from(raw.subarray(offset + 4, offset + 4 + length))
  for (let index = 0; index < body.length; index += 1) body[index] ^= mask[index % 4]
  return { opcode, body }
}

function readFrame(socket) {
  return new Promise(resolve => {
    const onData = chunk => { socket.off('data', onData); resolve(unmask(Buffer.from(chunk))) }
    socket.on('data', onData)
  })
}

const settle = () => new Promise(resolve => setTimeout(resolve, 50))

test('a server-initiated request reaches the handler, and its response frame is written back', async t => {
  const { client, socket } = await gateway(t)
  const seen = []
  t.after(client.onServerRequest(request => seen.push(request)))
  socket.write(frame({ jsonrpc: '2.0', id: 'srq-abc123', method: 'clarify',
    params: { session_id: 'native', questions: [{ qid: 'q0', question: 'Which?', choices: ['A', 'B'] }] } }))
  await settle()
  assert.deepEqual(seen, [{ id: 'srq-abc123', method: 'clarify',
    params: { session_id: 'native', questions: [{ qid: 'q0', question: 'Which?', choices: ['A', 'B'] }] } }])
  const reply = readFrame(socket)
  client.respond('srq-abc123', { answers: { q0: 'A' } })
  const written = await reply
  assert.equal(written.opcode, 0x1)
  assert.deepEqual(JSON.parse(written.body.toString('utf8')),
    { jsonrpc: '2.0', id: 'srq-abc123', result: { answers: { q0: 'A' } } })
})

test('gateway request routing keeps own responses, events and server requests apart', async t => {
  const { client, socket } = await gateway(t)
  const events = []
  const requests = []
  t.after(client.onEvent((type, payload) => events.push([type, payload])))
  t.after(client.onServerRequest(request => requests.push(request.method)))
  socket.write(frame({ jsonrpc: '2.0', method: 'event', params: { type: 'session.info', payload: { model: 'm' }, session_id: 'native' } }))
  const pending = client.request('session.history', { session_id: 'native' })
  const sent = await readFrame(socket)
  const askId = JSON.parse(sent.body.toString('utf8')).id
  socket.write(frame({ jsonrpc: '2.0', id: askId, result: { count: 0, messages: [] } }))
  await pending
  await settle()
  assert.deepEqual(events, [['session.info', { model: 'm' }]])
  assert.deepEqual(requests, [])
})

test('an unknown server method is answered with -32601 rather than a result', async t => {
  const { client, socket } = await gateway(t)
  t.after(client.onServerRequest(request => client.respondError(request.id, -32601, 'method not found')))
  const reply = readFrame(socket)
  socket.write(frame({ jsonrpc: '2.0', id: 'srq-zzz999', method: 'preview.read', params: { session_id: 'native' } }))
  assert.deepEqual(JSON.parse((await reply).body.toString('utf8')),
    { jsonrpc: '2.0', id: 'srq-zzz999', error: { code: -32601, message: 'method not found' } })
})

test('a server request carrying no method is ignored instead of answered', async t => {
  const { client, socket } = await gateway(t)
  const seen = []
  t.after(client.onServerRequest(request => seen.push(request)))
  socket.write(frame({ jsonrpc: '2.0', id: 'srq-nomethod' }))
  await settle()
  assert.deepEqual(seen, [])
})

test('a late answer to a request already settled does not crash or reach a handler', async t => {
  const { client, socket } = await gateway(t)
  const seen = []
  t.after(client.onServerRequest(request => seen.push(request)))
  socket.write(frame({ jsonrpc: '2.0', id: 'srq-late', result: { choice: 'once' } }))
  await settle()
  assert.deepEqual(seen, [])
  socket.write(frame({ jsonrpc: '2.0', id: 'srq-next', method: 'clarify', params: { session_id: 'native', questions: [] } }))
  await settle()
  assert.deepEqual(seen.map(request => request.method), ['clarify'])
})

test('advertising server requests reports the methods Hermes will ask', async t => {
  const { client, socket } = await gateway(t)
  const advertising = client.advertiseServerRequests()
  const sent = JSON.parse((await readFrame(socket)).body.toString('utf8'))
  assert.equal(sent.method, 'client.capabilities')
  assert.deepEqual(sent.params, { server_requests: true })
  socket.write(frame({ jsonrpc: '2.0', id: sent.id, result: { server_requests: ['approval', 'clarify'] } }))
  assert.deepEqual(await advertising, ['approval', 'clarify'])
})

test('a refused advertisement rejects instead of claiming the capability', async t => {
  const { client, socket } = await gateway(t)
  const advertising = client.advertiseServerRequests()
  const sent = JSON.parse((await readFrame(socket)).body.toString('utf8'))
  socket.write(frame({ jsonrpc: '2.0', id: sent.id, error: { code: -32601, message: 'unknown method' } }))
  await assert.rejects(advertising, /unknown method/)
})

test('an advertisement missing the method list is refused rather than assumed', async t => {
  const { client, socket } = await gateway(t)
  const advertising = client.advertiseServerRequests()
  const sent = JSON.parse((await readFrame(socket)).body.toString('utf8'))
  socket.write(frame({ jsonrpc: '2.0', id: sent.id, result: {} }))
  await assert.rejects(advertising, /did not confirm/)
})
