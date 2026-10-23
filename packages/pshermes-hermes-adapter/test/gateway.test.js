import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { connectGateway } from '../src/gateway.js'

async function gateway(t) {
  const server = createServer()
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
