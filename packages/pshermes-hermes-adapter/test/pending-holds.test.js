import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { admissionHoldMessage, clearPending, readPending, setPending, stageDshActivation } from '../src/pending-holds.js'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-pending-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

test('a missing pending file reads as no holds on any runtime', async t => {
  const pending = await readPending(await fixture(t))
  assert.deepEqual(pending, { version: 1, holds: { pi: 'none', hermes: 'none', dsh: 'none' }, generations: { pi: 0, hermes: 0, dsh: 0 } })
})

test('setPending raises a hold and writes it with owner-only permissions', async t => {
  const directory = await fixture(t)
  await setPending(directory, 'hermes', 'credential')
  assert.equal((await readPending(directory)).holds.hermes, 'credential')
  if (process.platform !== 'win32') assert.equal((await stat(join(directory, '.pshermes-pending.json'))).mode & 0o777, 0o600)
})

test('a raise never lowers an existing hold', async t => {
  const directory = await fixture(t)
  await setPending(directory, 'hermes', 'model')
  await setPending(directory, 'hermes', 'credential')
  assert.equal((await readPending(directory)).holds.hermes, 'model', 'a credential hold does not lower a model hold')
  await setPending(directory, 'hermes', 'none')
  assert.equal((await readPending(directory)).holds.hermes, 'model', 'asking for none does not clear a hold')
})

test('a credential hold escalates to a model hold', async t => {
  const directory = await fixture(t)
  await setPending(directory, 'hermes', 'credential')
  await setPending(directory, 'hermes', 'model')
  assert.equal((await readPending(directory)).holds.hermes, 'model', 'model is the only allowed escalation')
})

test('overlapping raises do not lose the higher hold', async t => {
  const directory = await fixture(t)
  await Promise.all([setPending(directory, 'hermes', 'model'), setPending(directory, 'hermes', 'credential')])
  assert.equal((await readPending(directory)).holds.hermes, 'model', 'a stale credential write must not drop the model hold')
})

test('clearPending drops only the named runtime hold', async t => {
  const directory = await fixture(t)
  await setPending(directory, 'hermes', 'model')
  await setPending(directory, 'pi', 'credential')
  await clearPending(directory, 'hermes')
  assert.deepEqual((await readPending(directory)).holds, { pi: 'credential', hermes: 'none', dsh: 'none' })
})

test('corrupt pending JSON is a defect, not a silent all-clear', async t => {
  const directory = await fixture(t)
  await writeFile(join(directory, '.pshermes-pending.json'), '{"version":1,"holds":{')
  await assert.rejects(readPending(directory), /Model configuration: pending: invalid JSON/)
  await writeFile(join(directory, '.pshermes-pending.json'), '{"version":1,"holds":{"hermes":"stale"}}')
  await assert.rejects(readPending(directory), /Model configuration: pending: invalid pending state/)
})

test('the composer copy names only the runtime with a pending hold', async t => {
  const directory = await fixture(t)
  await setPending(directory, 'hermes', 'model')
  const { holds } = await readPending(directory)
  assert.deepEqual(admissionHoldMessage(holds, 'hermes'), { kind: 'model', message: 'モデル構成の適用待ちです' })
  assert.equal(admissionHoldMessage(holds, 'pi'), undefined, 'an unaffected runtime is not held')
  assert.equal(admissionHoldMessage(holds, 'unknown-runtime'), undefined)
  assert.deepEqual(admissionHoldMessage({ hermes: 'credential' }, 'hermes'),
    { kind: 'credential', message: 'キー変更の適用待ちです。ダッシュボードで適用してください' })
})

test('the pending file is JSON the dashboard can read back', async t => {
  const directory = await fixture(t)
  await setPending(directory, 'dsh', 'credential')
  assert.deepEqual(JSON.parse(await readFile(join(directory, '.pshermes-pending.json'), 'utf8')),
    { version: 1, holds: { pi: 'none', hermes: 'none', dsh: 'credential' }, generations: { pi: 0, hermes: 0, dsh: 1 } })
})

test('legacy pending generations default to zero and conditional clearing cannot erase a later raise', async t => {
  const directory = await fixture(t)
  await writeFile(join(directory, '.pshermes-pending.json'), JSON.stringify({ version: 1,
    holds: { pi: 'credential', hermes: 'model', dsh: 'none' } }))
  assert.deepEqual((await readPending(directory)).generations, { pi: 0, hermes: 0, dsh: 0 })
  assert.deepEqual(await clearPending(directory, 'hermes', 0), { cleared: true })
  await setPending(directory, 'pi', 'credential')
  assert.equal((await readPending(directory)).generations.pi, 1)
  assert.deepEqual(await clearPending(directory, 'pi', 0), { cleared: false })
  assert.equal((await readPending(directory)).holds.pi, 'credential')
  assert.deepEqual(await clearPending(directory, 'pi', 1), { cleared: true })
})

test('same-kind and lower-kind non-none raises advance the generation; none does not', async t => {
  const directory = await fixture(t)
  for (const kind of ['model', 'model', 'credential', 'none']) await setPending(directory, 'pi', kind)
  assert.equal((await readPending(directory)).generations.pi, 3)
})

test('malformed pending generations fail closed', async t => {
  const directory = await fixture(t)
  for (const generations of [null, [], 'bad', { pi: -1 }, { pi: 0.5 }, { pi: '1' }]) {
    await writeFile(join(directory, '.pshermes-pending.json'), JSON.stringify({ version: 1, holds: {}, generations }))
    await assert.rejects(readPending(directory), /invalid pending generation/)
  }
})

test('dsh activation evidence survives raises and other-runtime clears; only its conditional clear consumes it', async t => {
  const directory = await fixture(t)
  await setPending(directory, 'dsh', 'model')
  const activation = { generation: 1, fingerprint: 'a'.repeat(64) }
  await stageDshActivation(directory, activation.generation, activation.fingerprint)
  await Promise.all([setPending(directory, 'dsh', 'credential'), clearPending(directory, 'pi', 0), clearPending(directory, 'hermes', 0)])
  assert.deepEqual((await readPending(directory)).dshActivation, activation)
  assert.deepEqual(await clearPending(directory, 'dsh', activation.generation), { cleared: false })
  assert.equal((await readPending(directory)).holds.dsh, 'model')
  assert.deepEqual((await readPending(directory)).dshActivation, activation)
  await stageDshActivation(directory, 2, activation.fingerprint)
  assert.deepEqual(await clearPending(directory, 'dsh', 2), { cleared: true })
  assert.equal((await readPending(directory)).dshActivation, undefined)
  assert.equal(JSON.parse(await readFile(join(directory, '.pshermes-pending.json'), 'utf8')).dshActivation, undefined)
})

test('malformed optional dsh activation evidence fails closed without a schema version change', async t => {
  const directory = await fixture(t)
  for (const dshActivation of [null, [], 'bad', {}, { generation: -1, fingerprint: 'a'.repeat(64) },
    { generation: 0.5, fingerprint: 'a'.repeat(64) }, { generation: '1', fingerprint: 'a'.repeat(64) },
    { generation: 1, fingerprint: 'bad' }, { generation: 1, fingerprint: 7 }]) {
    await writeFile(join(directory, '.pshermes-pending.json'), JSON.stringify({ version: 1, holds: { dsh: 'model' }, dshActivation }))
    await assert.rejects(readPending(directory), /invalid dsh activation evidence/)
    await assert.rejects(clearPending(directory, 'dsh', 0), /invalid dsh activation evidence/)
  }
})
