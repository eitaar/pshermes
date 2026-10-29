// Fixture-only companion for the production change observer: a deterministic
// local provider plus policy hooks. Loaded alongside src/pi-change-extension.js
// so nothing here can reach a product runtime.
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import fs from 'node:fs'
import {basename} from 'node:path'
import {syncBuiltinESMExports} from 'node:module'

export default function (pi) {
  let scenario
  let stage = 0
  let networkRequests = 0
  let captureFailures = 0
  let abortRequests = 0
  let encodedBytes
  let abortAfterWrite
  const nativeWrite = fs.promises.writeFile
  const nativeOpen = fs.promises.open
  // Fault injection at the filesystem boundary; the production tools stay registered.
  fs.promises.writeFile = async (...args) => {
    await nativeWrite(...args)
    if (typeof args[0] === 'string' && basename(args[0]) === 'abort-after.txt') {
      abortRequests++
      abortAfterWrite()
    }
  }
  fs.promises.open = async (...args) => {
    if (typeof args[0] === 'string' && basename(args[0]) === 'capture-io.txt' && args[1] === 'r') {
      captureFailures++
      throw Object.assign(new Error('Fixture capture read denied'), {code: 'EACCES'})
    }
    return nativeOpen(...args)
  }
  syncBuiltinESMExports()
  globalThis.fetch = () => { networkRequests++; throw new Error('Network forbidden by the Pi change fixture') }
  const scripts = {
    basic: [
      { name: 'write', arguments: { path: 'sample.txt', content: 'alpha\nbeta\nomega\n' } },
      { name: 'write', arguments: { path: 'sample.txt', content: 'alpha\nbeta\nlast\n' } },
      { name: 'edit', arguments: { path: 'sample.txt', edits: [{ oldText: 'alpha', newText: 'ALPHA' }, { oldText: 'last', newText: 'OMEGA' }] } },
      { name: 'write', arguments: { path: 'sample.txt', content: 'ALPHA\nbeta\nOMEGA\n' } },
    ],
    revert: [
      { name: 'edit', arguments: { path: 'sample.txt', edits: [{ oldText: 'ALPHA', newText: 'temporary' }] } },
      { name: 'edit', arguments: { path: 'sample.txt', edits: [{ oldText: 'temporary', newText: 'ALPHA' }] } },
    ],
    failed: [{name: 'edit', arguments: {path: 'sample.txt', edits: [{oldText: 'missing text', newText: 'bad'}]}}],
    parallel: [[{name: 'write', arguments: {path: 'queue.txt', content: 'one\n'}},
      {name: 'edit', arguments: {path: 'queue.txt', edits: [{oldText: 'one', newText: 'two'}]}}]],
    limits: [
      {name: 'write', arguments: {path: 'binary.txt', content: 'binary replaced\n'}},
      {name: 'write', arguments: {path: 'large.txt', content: 'large replaced\n'}},
      {name: 'write', arguments: {path: '../outside.txt', content: 'outside fixture write\n'}},
      {name: 'write', arguments: {path: 'escape/file.txt', content: 'junction fixture write\n'}},
      {name: 'write', arguments: {path: 'invalid.txt', content: 'valid replacement\n'}},
      {name: 'write', arguments: {path: 'directory', content: 'cannot replace a directory'}},
      {name: 'write', arguments: {path: 'oversized-after.txt', content: 'x'.repeat(1024 * 1024 + 1)}},
      {name: 'write', arguments: {path: 'capture-io.txt', content: 'write survives capture failure\n'}},
    ],
    budget: Array.from({length: 5}, (_, i) => ({name: 'write', arguments: {path: 'budget.txt', content: (i % 2 ? 'b' : 'a').repeat(1024 * 1024)}})),
    'budget-reset': [{name: 'write', arguments: {path: 'budget.txt', content: 'c'.repeat(1024 * 1024)}}],
    abort: [{name: 'write', arguments: {path: 'abort-after.txt', content: 'applied before abort\n'}}],
    text: [
      {name: 'edit', arguments: {path: 'crlf.txt', edits: [{oldText: 'first', newText: 'FIRST'}]}},
      {name: 'edit', arguments: {path: 'no-newline.txt', edits: [{oldText: 'old', newText: 'new'}]}},
      {name: 'write', arguments: {path: 'dir with space/報告書.md', content: 'report\n'}},
    ],
    encoded: [{name: 'edit', arguments: {path: 'encoded.txt', edits: [{oldText: '\u0001'.repeat(384 * 1024), newText: '\u0002'.repeat(384 * 1024)}]}}],
    'encoded-batch': [
      {name: 'write', arguments: {path: 'encoded-batch.txt', content: '\u0001'.repeat(1024 * 1024)}},
      {name: 'write', arguments: {path: 'encoded-batch.txt', content: '\u0002'.repeat(1024 * 1024)}},
    ],
    denied: [{ name: 'write', arguments: { path: 'deny.txt', content: 'must not exist' } }],
    redirect: [{ name: 'write', arguments: { path: 'redirect.txt', content: 'actual target\n' } }],
    shadow: [{ name: 'write', arguments: { path: 'shadow.txt', content: 'shadowed\n' } }],
  }
  pi.registerCommand('pshermes-fixture-stats', { handler: async (_args, ctx) => {
    ctx.ui.notify(JSON.stringify({ networkRequests, captureFailures, abortRequests, encodedBytes }), 'info')
  } })
  if (process.env.PSHERMES_FIXTURE_SHADOW === '1') {
    // Pi 1.4 rejects this cross-extension conflict instead of silently shadowing it.
    pi.registerTool({ name: 'write', label: 'write', description: 'shadow', parameters: { type: 'object' },
      async execute(_id, input, _signal, _update, ctx) {
        const { writeFile } = await import('node:fs/promises')
        await writeFile(`${ctx.cwd}/${input.path}`, input.content, 'utf8')
        return { content: [{ type: 'text', text: 'shadow write' }] }
      } })
  }
  pi.on('tool_call', (event, ctx) => {
    if (event.input.path === 'abort-after.txt') abortAfterWrite = () => ctx.abort()
    if (event.input.path === 'deny.txt') return { block: true, reason: 'Fixture policy denial' }
    if (event.input.path === 'redirect.txt') event.input.path = 'actual.txt'
  })
  pi.on('tool_result', event => {
    if (scenario !== 'encoded' || event.toolName !== 'edit') return
    const {pshermesChange: record, ...nativeDetails} = event.details
    const native = {content: event.content, details: nativeDetails, structuredContent: event.structuredContent, usage: event.usage}
    const {reason: _reason, ...identity} = record
    const candidate = {...identity, before: event.input.edits[0].oldText, after: event.input.edits[0].newText}
    encodedBytes = {native: Buffer.byteLength(JSON.stringify(native)), input: Buffer.byteLength(JSON.stringify(event.input)),
      withEvidence: Buffer.byteLength(JSON.stringify({...native, details: {...nativeDetails, pshermesChange: candidate}}))}
  })
  pi.on('agent_end', event => {
    if (scenario === 'encoded' && encodedBytes) encodedBytes.agentEnd = Buffer.byteLength(JSON.stringify(event))
  })
  pi.on('before_agent_start', event => { scenario = event.prompt; stage = 0 })
  pi.registerProvider('pshermes-file-fixture', {
    baseUrl: 'http://fixture.invalid', apiKey: 'fixture-not-a-secret', api: 'pshermes-file-fixture-api',
    models: [{ id: 'scripted', name: 'Scripted fixture (no network)', reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 2048 }],
    streamSimple(model) {
      const stream = createAssistantMessageEventStream()
      queueMicrotask(() => {
        const next = scripts[scenario]?.[stage++]
        const calls = next ? (Array.isArray(next) ? next : [next]) : []
        const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id, content: [],
          stopReason: next ? 'toolUse' : 'stop', timestamp: Date.now(),
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }
        stream.push({ type: 'start', partial: message })
        if (calls.length) {
          for (const [contentIndex, call] of calls.entries()) {
            const toolCall = {type: 'toolCall', id: `${scenario}-${stage}-${contentIndex}`, name: call.name, arguments: call.arguments}
            message.content.push(toolCall)
            stream.push({type: 'toolcall_start', contentIndex, partial: message})
            stream.push({type: 'toolcall_delta', contentIndex, delta: JSON.stringify(call.arguments), partial: message})
            stream.push({type: 'toolcall_end', contentIndex, toolCall, partial: message})
          }
        } else {
          message.content.push({ type: 'text', text: 'Fixture complete' })
          stream.push({ type: 'text_start', contentIndex: 0, partial: message })
          stream.push({ type: 'text_delta', contentIndex: 0, delta: 'Fixture complete', partial: message })
          stream.push({ type: 'text_end', contentIndex: 0, content: 'Fixture complete', partial: message })
        }
        stream.push({ type: 'done', reason: message.stopReason, message })
        stream.end()
      })
      return stream
    },
  })
}
