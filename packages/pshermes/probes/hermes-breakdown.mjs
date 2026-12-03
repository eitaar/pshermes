// Probe-only: call the real RPC on the adapter's own socket after its ordinary idle checkpoint.
import assert from 'node:assert/strict'
import { copyFile, cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function stageAdapter(source, target) {
  await mkdir(target)
  for (const name of ['package.json', 'dsh-layer.yml']) await copyFile(join(source, name), join(target, name))
  for (const name of ['src', 'assets']) await cp(join(source, name), join(target, name), { recursive: true })
  await symlink(join(source, 'node_modules'), join(target, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const runtime = join(target, 'src', 'runtime.js'), original = await readFile(runtime, 'utf8')
  const checkpoint = 'await checkpoint(gateway)'
  assert.equal(original.split(checkpoint).length, 2)
  await writeFile(runtime, original.replace(checkpoint, `${checkpoint}\n        if (reply.text === 'offline complete ' + process.env.PROBE_TICK) await (await import(${JSON.stringify(import.meta.url)})).measure(gateway, sessionId, nativeSessionId, nativeStoredId, mappings)`))
}

export async function measure(gateway, view, live, stored, mappings) {
  const path = name => join(process.env.HOME, `breakdown-${name}.json`)
  try {
    const { active, idle } = JSON.parse(await readFile(path('views'), 'utf8'))
    assert.equal(view, active); assert.notEqual(view, idle)
    assert.equal(mappings.get(view)?.storedId, stored); assert.equal(mappings.get(view)?.pending, false)
    assert.ok(mappings.views().some(([id]) => id === idle))
    const read = async id => {
      const { context_used: used, context_max: max, context_percent: percent, context_estimated: estimated, context_source: source } = await gateway.request('session.context_breakdown', { session_id: id })
      assert.ok([used, max, percent].every(v => Number.isSafeInteger(v) && v >= 0))
      assert.ok(percent <= 100 && ['provider_usage', 'provider_usage_plus_estimate', 'local_estimate'].includes(source))
      assert.equal(estimated, source !== 'provider_usage')
      return { used, max, percent, estimated, source }
    }
    const result = { active: await read(live), idle: null }
    const neighbor = mappings.get(idle)
    if (neighbor) {
      assert.notEqual(neighbor.storedId, stored)
      const { sessions } = await gateway.request('session.active_list', {})
      const matches = sessions.filter(row => row.session_key === neighbor.storedId)
      assert.equal(matches.length, 1); assert.notEqual(matches[0].id, live)
      result.idle = await read(matches[0].id)
    }
    await writeFile(path('result'), JSON.stringify(result), { flag: 'wx' })
  } catch (error) {
    await writeFile(path('result'), JSON.stringify({ error: String(error.message).slice(0, 200) }), { flag: 'wx' })
  }
}
