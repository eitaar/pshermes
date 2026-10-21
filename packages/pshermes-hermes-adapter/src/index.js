/**
 * pshermes Hermes adapter: claims one routed session and answers it with a
 * real Hermes turn.
 *
 * The adapter starts its own `hermes serve` (loopback, OS-assigned port, a
 * per-process session token), reads the readiness sentinel from stdout, and
 * speaks the gateway's JSON-RPC over WebSocket. Hermes owns the model call and
 * its own history; this plugin only records the exchange as standard session
 * events so the existing dsh Chat view renders it.
 *
 * Streaming is not forwarded: the reply is committed on `message.complete`.
 */

import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { connectGateway } from './gateway.js'

export const name = 'pshermes-hermes-adapter'

/** Services needed to write the agentless session's log. */
export const inject = ['sessions', 'sessionQuery', 'agents']

const READY_PATTERN = /HERMES_BACKEND_READY port=(\d+)/
const START_TIMEOUT_MS = 90_000
const TURN_TIMEOUT_MS = 600_000

/**
 * Start one Hermes backend and wait for its readiness sentinel.
 * @param binary - absolute path to the hermes executable.
 * @param token - process session token the gateway will require.
 * @param log - logger for lifecycle lines.
 * @returns the bound port and a stop function.
 */
export function startBackend(binary, token, log) {
  const child = spawn(binary, ['serve', '--host', '127.0.0.1', '--port', '0'], {
    env: { ...process.env, HERMES_DASHBOARD_SESSION_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let output = ''
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop()
      reject(new Error('hermes serve did not report readiness in time'))
    }, START_TIMEOUT_MS)
    const stop = () => {
      clearTimeout(timer)
      if (!child.killed) child.kill()
    }
    const scan = chunk => {
      output += chunk.toString('utf8')
      const match = READY_PATTERN.exec(output)
      if (match === null) return
      clearTimeout(timer)
      log.info('hermes backend ready on port %s', match[1])
      resolve({ port: Number(match[1]), stop })
    }
    child.stdout.on('data', scan)
    child.stderr.on('data', scan)
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('exit', (code) => {
      if (output.includes('HERMES_BACKEND_READY')) return
      clearTimeout(timer)
      reject(new Error(`hermes serve exited with code ${code ?? 'unknown'} before readiness`))
    })
  })
}

/**
 * Mount the adapter.
 * @param ctx - Host Cordis context.
 * @param config - `sessionId` to claim and an optional absolute `hermesBinary`.
 */
export function apply(ctx, config = {}) {
  return install(ctx, config, { startBackend, connectGateway })
}

/**
 * Mount the adapter with explicit transport dependencies (tests inject stubs).
 * @param ctx - Host Cordis context.
 * @param config - `sessionId` to claim and an optional absolute `hermesBinary`.
 * @param deps - backend starter and gateway connector.
 */
export function install(ctx, config = {}, deps) {
  const { startBackend: startBackendDep, connectGateway: connectGatewayDep } = deps
  const sessionId = config.sessionId
  if (typeof sessionId !== 'string' || sessionId === '') {
    throw new Error('pshermes-hermes-adapter: config.sessionId is required')
  }
  const binary = config.hermesBinary
    ?? process.env.PSHERMES_HERMES_BIN
    ?? `${process.env.LOCALAPPDATA ?? ''}\\hermes\\bin\\hermes.exe`
  const log = ctx.logger('pshermes')
  const token = randomBytes(24).toString('hex')

  let backend
  let client
  let nativeSessionId
  let connecting

  const ensureClient = async () => {
    connecting ??= (async () => {
      backend = await startBackendDep(binary, token, log)
      client = await connectGatewayDep({ port: backend.port, token })
      log.info('hermes gateway connected')
      return client
    })().catch(error => { connecting = undefined; throw error })
    return connecting
  }

  ctx.effect(() => () => {
    client?.close()
    backend?.stop()
  }, 'pshermes-hermes-adapter.backend')

  ctx.on('pshermes/prompt', async attempt => {
    if (attempt.sessionId !== sessionId) return
    if (ctx.agents.get(sessionId)) {
      throw new Error(`pshermes-hermes-adapter: session ${sessionId} unexpectedly has a native Agent`)
    }
    const session = ctx.sessions.get(sessionId)
    if (session === undefined) throw new Error(`pshermes-hermes-adapter: session ${sessionId} is not live`)
    const text = (attempt.request.content ?? [])
      .filter(part => part.type === 'text')
      .map(part => part.text)
      .join('')
    if (text.trim() === '') throw new Error('prompt content must include non-whitespace text')

    const gateway = await ensureClient()
    if (nativeSessionId === undefined) {
      const created = await gateway.request('session.create', {})
      nativeSessionId = created?.session_id
      if (typeof nativeSessionId !== 'string') throw new Error('hermes gateway returned no session_id')
      log.info('hermes session created: %s', nativeSessionId)
    }

    // Nothing is written until Hermes actually starts answering, so a failed
    // submit leaves no dangling turn and no user message.
    let turn
    let started = false
    let committedSeq
    let messageId
    const startTurn = async () => {
      const { events } = await ctx.sessionQuery.readSession(sessionId)
      turn = events.reduce(
        (last, event) => event.type === 'turn/start' ? Math.max(last, event.data.turn) : last, 0) + 1
      messageId = randomUUID()
      session.append('turn/start', { turn })
      session.append('user/message', {
        id: randomUUID(),
        role: 'user',
        source: { kind: 'user', rpcId: attempt.request.requestId },
        content: [{ type: 'text', text }],
      }, { surfaceOp: 'append' })
      session.append('step/start', { turn, step: 1 })
      started = true
    }
    let commitChain = Promise.resolve()
    const doCommit = async partial => {
      if (!started) await startTurn()
      const message = {
        id: messageId,
        role: 'assistant',
        source: { kind: 'model', provider: 'hermes', model: nativeSessionId },
        content: [{ type: 'text', text: partial }],
      }
      // Progressive rendering through the unchanged Chat view: each update
      // replaces the previous partial assistant node in the surface.
      const surfaceOp = committedSeq === undefined
        ? 'append'
        : { op: 'replace', startSeq: committedSeq, endSeq: committedSeq }
      committedSeq = session.append('assistant/message', { turn, step: 1, stream: [], message }, { surfaceOp }).seq
      await ctx.sessions.flush(session)
    }
    // One commit at a time: a throttled partial must never land after the final text.
    const commit = partial => (commitChain = commitChain.then(() => doCommit(partial)))
    const closeFailedTurn = async error => {
      if (!started) return
      try {
        session.append('step/end', { turn, step: 1 })
        session.append('turn/end', { turn, reason: { kind: 'error', error: { message: String(error?.message ?? error), code: 'UNKNOWN' } } })
        await ctx.sessions.flush(session)
      } catch (flushError) {
        log.error('could not close the failed turn: %s', flushError?.message)
      }
    }

    const INTERVAL_MS = 700
    let lastCommit = 0
    let reply
    try {
      reply = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('hermes turn timed out')), TURN_TIMEOUT_MS)
        let collected = ''
        gateway.onEvent((type, payload) => {
          if (type === 'message.delta' && typeof payload.text === 'string') {
            collected += payload.text
            const now = Date.now()
            if (collected.trim() !== '' && now - lastCommit >= INTERVAL_MS) {
              lastCommit = now
              void commit(collected).catch(error => log.error('partial commit failed: %s', error?.message))
            }
          } else if (type === 'message.complete') {
            clearTimeout(timer)
            resolve(typeof payload.text === 'string' && payload.text !== '' ? payload.text : collected)
          } else if (type === 'error') {
            clearTimeout(timer)
            reject(new Error(payload.message ?? 'hermes reported an error'))
          }
        })
        gateway.request('prompt.submit', { session_id: nativeSessionId, text })
          .catch(error => { clearTimeout(timer); reject(error) })
      })
    } catch (error) {
      await closeFailedTurn(error)
      throw error
    }

    commitChain = commitChain.then(() => doCommit(reply))
    await commitChain
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
    await ctx.sessions.flush(session)

    attempt.handled = true
    attempt.result = { accepted: true }
  })
}
