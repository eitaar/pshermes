import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { historyFingerprint } from '../src/mapping.js'

test('canonical history must be complete and its fingerprint detects edits', () => {
  assert.throws(() => historyFingerprint({ count: 2, messages: [] }), /incomplete/)
  const original = { count: 1, messages: [{ row_id: 1, role: 'user', text: 'original' }] }
  assert.equal(historyFingerprint(original), historyFingerprint(structuredClone(original)))
  assert.notEqual(historyFingerprint(original), historyFingerprint({ count: 1, messages: [{ ...original.messages[0], text: 'changed' }] }))
  const tool = { count: 1, messages: [{ role: 'tool', name: 'terminal', tool_call_id: 'call-1', args: { command: 'echo original' } }] }
  const changed = structuredClone(tool)
  changed.messages[0].args.command = 'echo changed'
  assert.notEqual(historyFingerprint(tool), historyFingerprint(changed))
})

test('mapping declaration is accepted by the installed Host SDK', { skip: !process.env.PSHERMES_DSH_ENTRY }, () => {
  const source = `
    import assert from 'node:assert/strict';
    import { openMappings } from ${JSON.stringify(new URL('../src/mapping.js', import.meta.url).href)};
    process.argv[1] = process.env.PSHERMES_DSH_ENTRY;
    let spec;
    const records = new Map();
    const mappings = await openMappings({ storageDomain: { async open(value) {
      spec = value;
      return { table: () => ({ get: key => records.get(key), put: async (key, row) => records.set(key, row) }), close() {} };
    } } });
    assert.match(spec.name, /^[a-z][a-z0-9_]*$/);
    await mappings.put('test', { storedId: 'stored', fingerprint: 'hash', pending: false });
    assert.equal(mappings.get('test').storedId, 'stored');
    await mappings.close();
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})
