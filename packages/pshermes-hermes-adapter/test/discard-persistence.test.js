import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const fixture = fileURLToPath(new URL('../fixtures/discard-persistence.mjs', import.meta.url))
const skip = !process.env.PSHERMES_DSH_ENTRY
function run(root, mode, cut = '') {
  const result = spawnSync(process.execPath, [fixture, root, mode, cut], { encoding: 'utf8', timeout: 20_000 })
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout)
  return JSON.parse(result.stdout.trim().split('\n').at(-1))
}

for (const prefix of ['text', 'unresolved-tool']) {
  const cuts = ['before-flush', 'after-flush', 'before-index', 'after-index']
  if (prefix === 'unresolved-tool') cuts.push('after-tool-result')
  for (const cut of cuts) {
    test(`a killed ${prefix} discard at ${cut} reopens real SDK storage without replay or loss`, { skip, timeout: 30_000 }, async t => {
      const root = await mkdtemp(join(tmpdir(), 'pshermes-discard-cut-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      run(root, 'seed', prefix === 'text' ? '' : prefix)
      const child = spawn(process.execPath, [fixture, root, 'discard', cut], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
      let stderr = ''
      child.stderr.on('data', chunk => { stderr += chunk })
      child.stdout.resume()
      t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`No ${cut} barrier: ${stderr}`)), 15_000)
        child.once('message', message => { clearTimeout(timer); assert.equal(message.stage, cut); resolve() })
        child.once('exit', code => { clearTimeout(timer); reject(new Error(`Child exited ${code}: ${stderr}`)) })
        child.once('error', reject)
      })
      const exited = once(child, 'exit')
      child.kill('SIGKILL')
      await exited
      const saved = JSON.parse(await readFile(join(root, 'index', 'pshermes_hermes.json'), 'utf8')).tables.sessions['session-discard-persistence']
      assert.equal(saved.pending, cut !== 'after-index')
      assert.equal((saved.checkpoint ?? saved.abandoned?.checkpoint).text, 'original abandoned prefix')
      assert.deepEqual(run(root, 'verify').turns, ['aborted', 'completed'])
      const calls = (await readFile(join(root, 'requests.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
      assert.deepEqual(calls.filter(call => call.method === 'prompt.submit').map(call => call.params.text), ['fresh input'])
      assert.equal(calls.some(call => call.method === 'session.create' || call.method === 'session.interrupt'), false)
    })
  }
}

for (const prefix of ['unresolved-tool', 'prior-tool-result']) {
  test(`discard closes ${prefix} with SDK outcome-unknown recovery, never replay`, { skip }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'pshermes-discard-tool-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    run(root, 'seed', prefix)
    assert.deepEqual(run(root, 'verify').turns, ['aborted', 'completed'])
  })
}

for (const prefix of ['advertised-tool', 'mixed-advertised']) {
  test(`discard refuses ${prefix} without claiming the remote tool never started`, { skip }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'pshermes-discard-advertised-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    run(root, 'seed', prefix)
    assert.equal(run(root, 'refuse-tool').pending, true)
  })
}

test('discard can finish a persisted step-end prefix without duplicating its closure', { skip }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'pshermes-discard-step-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  run(root, 'seed', 'closed-step')
  assert.deepEqual(run(root, 'verify').turns, ['aborted', 'completed'])
})
