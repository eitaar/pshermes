import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

test('real dsh storage removes a Pi session and its native history in one pass', {
  skip: !process.env.PSHERMES_DSH_ENTRY,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'pshermes-delete-restart-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  // Deletion has no second leg to fail any more, so each pass settles it.
  for (const mode of ['seed', 'finish']) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../fixtures/pi-deletion-persistence.mjs', import.meta.url)), root, mode], {
      encoding: 'utf8', timeout: 30000,
    })
    assert.equal(result.status, 0, result.stderr + result.stdout)
    const report = JSON.parse(result.stdout.trim().split('\n').at(-1))
    assert.equal(report.status, 200)
    assert.equal(report.unrelatedPreserved, true)
  }
})
