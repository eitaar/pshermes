/**
 * Minimal RFC 6455 JSON-RPC client for the local Hermes gateway.
 *
 * Node's built-in WebSocket did not complete the upgrade against Hermes 0.22.2,
 * while a raw socket handshake did, so this speaks the framing directly and
 * has no dependencies. Text frames only; the gateway sends one JSON document
 * per frame.
 */

import { request } from 'node:http'
import { randomBytes } from 'node:crypto'

const PROTOCOL = 'hermes-gateway-v1'

/**
 * Open one authenticated gateway socket.
 * @param options - loopback port and the process session token.
 * @returns the connected client.
 */
export function connectGateway({ port, token, host = '127.0.0.1' }) {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString('base64')
    const req = request({
      host, port, path: `/api/ws?token=${encodeURIComponent(token)}`,
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket',
        'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Protocol': PROTOCOL,
      },
    })
    req.on('upgrade', (response, socket, head) => {
      req.setTimeout(0)
      if (response.statusCode !== 101) {
        socket.destroy()
        reject(new Error(`hermes gateway refused the upgrade: ${response.statusCode}`))
        return
      }
      const client = new GatewayClient(socket, { host, port, token })
      if (head.length > 0) client.feed(head)
      resolve(client)
    })
    req.on('response', response => {
      response.resume()
      reject(new Error(`hermes gateway answered ${response.statusCode} instead of upgrading`))
    })
    req.setTimeout(10_000, () => req.destroy(new Error('Hermes gateway handshake timed out')))
    req.on('error', reject)
    req.end()
  })
}

class GatewayClient {
  #socket
  #buffer = Buffer.alloc(0)
  #nextId = 1
  #pending = new Map()
  #closed = false
  #address

  get closed() { return this.#closed }

  constructor(socket, address) {
    this.#address = address
    this.#socket = socket
    socket.on('data', chunk => this.feed(chunk))
    socket.on('close', () => this.#fail(new Error('hermes gateway closed the socket')))
    socket.on('error', error => this.#fail(error))
  }

  /** Verify raw native rows when the display transcript hides canonical scaffolding. */
  async readCanonicalHistory(storedId, count) {
    if (typeof storedId !== 'string' || !storedId || !Number.isSafeInteger(count) || count < 0) {
      throw new Error('Hermes canonical history identity/count is invalid')
    }
    const { host, port, token } = this.#address
    const address = host === '::1' ? `[${host}]` : host
    const response = await fetch(`http://${address}:${port}/api/sessions/${encodeURIComponent(storedId)}/export`, {
      headers: { 'X-Hermes-Session-Token': token }, redirect: 'error', signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Hermes canonical history export failed (${response.status})`)
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.length
      if (bytes > 16 * 1024 * 1024) throw new Error('Hermes canonical history export exceeds 16 MiB')
      chunks.push(chunk)
    }
    let exported
    try { exported = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    catch { throw new Error('Hermes canonical history export is not valid JSON') }
    // shortcut: a single-session export cannot prove a compression lineage; refuse until native lineage export is available.
    if (exported?.id !== storedId || exported.parent_session_id || !Array.isArray(exported.messages)) {
      throw new Error('Hermes canonical history export identity/lineage is unverified')
    }
    let previous = 0
    for (const row of exported.messages) {
      if (!row || !Number.isSafeInteger(row.id) || row.id <= previous || row.session_id !== storedId
        || ![0, 1].includes(row.active) || typeof row.role !== 'string' || !Object.hasOwn(row, 'content')) {
        throw new Error('Hermes canonical history export contains invalid rows')
      }
      previous = row.id
    }
    const messages = exported.messages.filter(row => row.active === 1)
    if (messages.length !== count) throw new Error('Hermes canonical history export is incomplete or changed')
    return { count, messages }
  }

  /** Accept raw bytes from the socket and dispatch complete frames. */
  feed(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    for (;;) {
      const frame = this.#readFrame()
      if (frame === undefined) return
      if (frame.opcode === 0x8) { this.#fail(new Error('hermes gateway sent close')); return }
      if (frame.opcode === 0x9) { this.#write(0xa, frame.payload); continue }
      if (frame.opcode !== 0x1) continue
      let message
      try { message = JSON.parse(frame.payload.toString('utf8')) } catch { continue }
      this.#dispatch(message)
    }
  }

  #dispatch(message) {
    if (message.id !== undefined && this.#pending.has(message.id)) {
      const { resolve, reject } = this.#pending.get(message.id)
      this.#pending.delete(message.id)
      if (message.error) reject(new Error(message.error.message ?? 'hermes gateway error'))
      else resolve(message.result)
      return
    }
    // The other half of JSON-RPC: the backend asks this client a question and waits for the
    // frame carrying the same id. A frame with no method is a malformed response, not a request.
    if (typeof message.method === 'string') {
      const params = message.params ?? {}
      if (message.method !== 'event') {
        for (const handler of [...this.#serverRequestHandlers]) {
          handler({ id: message.id, method: message.method, params })
        }
        return
      }
      if (typeof params.type === 'string') {
        for (const listener of [...this.#listeners]) listener(params.type, params.payload ?? {}, params.session_id)
      }
    }
  }

  #listeners = new Set()
  #serverRequestHandlers = new Set()

  /** Subscribe to gateway events; return a disposer for this listener. */
  onEvent(listener) {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /** Subscribe to server-initiated requests; return a disposer for this handler. */
  onServerRequest(handler) {
    this.#serverRequestHandlers.add(handler)
    return () => { this.#serverRequestHandlers.delete(handler) }
  }

  /** Answer an open server request. */
  respond(id, result) { this.#writeReply({ jsonrpc: '2.0', id, result }) }

  /** Refuse an open server request; -32601 is "no handler", which Hermes withdraws rather than denies. */
  respondError(id, code, message) {
    this.#writeReply({ jsonrpc: '2.0', id, error: { code, ...(message === undefined ? {} : { message }) } })
  }

  #writeReply(payload) { this.#write(0x1, Buffer.from(JSON.stringify(payload), 'utf8')) }

  /**
   * Tell Hermes this connection answers server→client requests. Hermes sends nothing at all to a
   * client that never advertised (`_unanswerable`), so this must complete before a session can ask.
   * @returns the request methods Hermes will use on this connection.
   */
  async advertiseServerRequests() {
    const reply = await this.request('client.capabilities', { server_requests: true })
    const methods = reply?.server_requests
    if (!Array.isArray(methods) || methods.some(method => typeof method !== 'string')) {
      throw new Error('Hermes did not confirm the server-request capability')
    }
    return methods
  }

  /** Send one JSON-RPC request and await its result. */
  request(method, params, timeoutMs) {
    if (this.#closed) return Promise.reject(new Error('hermes gateway socket is closed'))
    const id = this.#nextId++
    let timer
    return new Promise((resolve, reject) => {
      if (timeoutMs) timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`Hermes ${method} timed out`))
      }, timeoutMs)
      this.#pending.set(id, { resolve, reject })
      this.#write(0x1, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params }), 'utf8'))
    }).finally(() => clearTimeout(timer))
  }

  #readFrame() {
    if (this.#buffer.length < 2) return undefined
    const opcode = this.#buffer[0] & 0x0f
    let length = this.#buffer[1] & 0x7f
    let offset = 2
    if (length === 126) {
      if (this.#buffer.length < 4) return undefined
      length = this.#buffer.readUInt16BE(2); offset = 4
    } else if (length === 127) {
      if (this.#buffer.length < 10) return undefined
      length = Number(this.#buffer.readBigUInt64BE(2)); offset = 10
    }
    if (this.#buffer.length < offset + length) return undefined
    const payload = this.#buffer.subarray(offset, offset + length)
    this.#buffer = this.#buffer.subarray(offset + length)
    return { opcode, payload }
  }

  #write(opcode, payload) {
    if (this.#closed) return
    const mask = randomBytes(4)
    const length = payload.length
    let header
    if (length < 126) header = Buffer.from([0x80 | opcode, 0x80 | length])
    else if (length < 65536) {
      header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 0x80 | 126; header.writeUInt16BE(length, 2)
    } else {
      header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(length), 2)
    }
    const masked = Buffer.from(payload)
    for (let index = 0; index < masked.length; index += 1) masked[index] ^= mask[index % 4]
    this.#socket.write(Buffer.concat([header, mask, masked]))
  }

  #fail(error) {
    if (this.#closed) return
    this.#closed = true
    for (const { reject } of this.#pending.values()) reject(error)
    this.#pending.clear()
    this.#socket.destroy()
    const listeners = [...this.#listeners]
    this.#listeners.clear()
    for (const listener of listeners) listener('error', { message: error.message })
  }

  /** Close the socket and reject outstanding work. */
  close() {
    this.#fail(new Error('hermes gateway client closed'))
  }
}
