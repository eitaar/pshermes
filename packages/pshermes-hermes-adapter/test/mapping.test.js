import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { historyFingerprint } from '../src/mapping.js'

test('a history fingerprint covers the projection and detects edits', () => {
  assert.throws(() => historyFingerprint({ count: 2 }), /no history/)
  // Hermes hides its own rows from the projection, so a projection shorter than `count` is
  // the normal case, not missing history.
  assert.equal(typeof historyFingerprint({ count: 5, messages: [{ row_id: 1, role: 'user', text: 'a' }] }), 'string')
  const original = { count: 1, messages: [{ row_id: 1, role: 'user', text: 'original' }] }
  assert.equal(historyFingerprint(original), historyFingerprint(structuredClone(original)))
  assert.notEqual(historyFingerprint(original), historyFingerprint({ count: 1, messages: [{ ...original.messages[0], text: 'changed' }] }))
  const tool = { count: 1, messages: [{ role: 'tool', name: 'terminal', tool_call_id: 'call-1', args: { command: 'echo original' } }] }
  const changed = structuredClone(tool)
  changed.messages[0].args.command = 'echo changed'
  assert.notEqual(historyFingerprint(tool), historyFingerprint(changed))
})

test('an existing v1 store still opens, so adding a table needs no version bump', { skip: !process.env.PSHERMES_DSH_ENTRY }, () => {
  const source = `
    import assert from 'node:assert/strict';
    import { openMappings } from ${JSON.stringify(new URL('../src/mapping.js', import.meta.url).href)};
    process.argv[1] = process.env.PSHERMES_DSH_ENTRY;
    // Stored document written before the views table existed.
    const stored = { version: 1, tables: { sessions: { previous: { storedId: 'stored', fingerprint: 'hash', pending: false } } } };
    let reopened;
    const mappings = await openMappings({ storageDomain: { async open(spec) {
      // The pinned dsh-storage-json backend rejects any version difference outright.
      if (stored.version !== spec.version) throw new Error('stored version ' + stored.version + ' != expected ' + spec.version);
      const tables = new Map(Object.keys(spec.tables).map(name => [name, new Map(Object.entries(stored.tables[name] ?? {}))]));
      return { table: name => ({
        get: key => tables.get(name).get(key),
        put: async (key, value) => { tables.get(name).set(key, value); reopened = tables.get(name) },
        entries: () => tables.get(name).entries(),
      }), close() {} };
    } } });
    assert.equal(mappings.get('previous').storedId, 'stored');
    assert.deepEqual(mappings.views(), []);
    await mappings.rememberView('fresh', { cwd: '/workspace' });
    assert.deepEqual([...reopened], [['fresh', { cwd: '/workspace' }]]);
    await mappings.close();
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

test('deletion intents survive index removal and prevent late mapping writes', { skip: !process.env.PSHERMES_DSH_ENTRY }, () => {
  const source = `
    import assert from 'node:assert/strict';
    import { openMappings } from ${JSON.stringify(new URL('../src/mapping.js', import.meta.url).href)};
    process.argv[1] = process.env.PSHERMES_DSH_ENTRY;
    const tables = new Map();
    const ctx = { storageDomain: { async open(spec) {
      for (const name of Object.keys(spec.tables)) if (!tables.has(name)) tables.set(name, new Map());
      return { table: name => ({ get: key => tables.get(name).get(key), entries: () => tables.get(name).entries(),
        put: async (key, value) => tables.get(name).set(key, structuredClone(value)),
        delete: async key => tables.get(name).delete(key) }), close() {} };
    } } };
    let mappings = await openMappings(ctx, 'pi');
    await mappings.put('owned', { storedId: 'native', fingerprint: 'hash', pending: false, sessionFile: '/pi/native.jsonl' });
    await mappings.rememberView('owned', { cwd: '/work' });
    const intent = { header: { id: 'owned', cwd: '/work', agentPreset: 'pshermes-pi-owned' }, storedId: 'native',
      nativeFile: { path: '/pi/native.jsonl', dev: '1', ino: '2' } };
    await mappings.beginDeletion('owned', intent);
    assert.throws(() => mappings.put('owned', { storedId: 'other', fingerprint: '', pending: false }), /delet/);
    assert.equal(mappings.get('owned').sessionFile, '/pi/native.jsonl');
    assert.equal(mappings.entries().length, 1);
    await mappings.forget('owned');
    await mappings.close();
    mappings = await openMappings(ctx, 'pi');
    assert.deepEqual(mappings.deletion('owned'), intent);
    assert.equal(mappings.get('owned'), undefined);
    assert.deepEqual(mappings.views(), []);
    assert.equal(mappings.deletions().length, 1);
    await mappings.finishDeletion('owned');
    assert.equal(mappings.deletions().length, 0);
    await mappings.close();
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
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
      return { table: () => ({ get: key => records.get(key), put: async (key, row) => records.set(key, row), entries: () => records.entries() }), close() {} };
    } } });
    assert.match(spec.name, /^[a-z][a-z0-9_]*$/);
    await mappings.put('test', { storedId: 'stored', fingerprint: 'hash', pending: false });
    assert.equal(mappings.get('test').storedId, 'stored');
    await mappings.put('partial', { storedId: 'stored', fingerprint: 'hash', pending: true, checkpoint: { turn: 2, text: 'prefix' } });
    assert.deepEqual(mappings.get('partial').checkpoint, { turn: 2, text: 'prefix' });
    await mappings.put('abandoned', { storedId: 'stored', fingerprint: 'hash', pending: false,
      abandoned: { at: 1, reason: 'abandoned by user', checkpoint: { turn: 2, text: 'archived' } } });
    assert.deepEqual(mappings.get('abandoned').abandoned.checkpoint, { turn: 2, text: 'archived' });
    await mappings.put('legacy', { storedId: 'stored', fingerprint: 'hash', pending: false,
      abandoned: { at: 1, reason: 'abandoned by user' }, checkpoint: { turn: 2, text: 'legacy prefix' } });
    assert.equal(mappings.get('legacy').checkpoint, undefined);
    assert.deepEqual(mappings.get('legacy').abandoned.checkpoint, { turn: 2, text: 'legacy prefix' });
    assert.throws(() => mappings.put('oversized-archive', { storedId: 'stored', fingerprint: 'hash', pending: false,
      abandoned: { at: 1, reason: 'abandoned by user', checkpoint: { turn: 2, text: 'x'.repeat(1_000_001) } } }));
    assert.throws(() => mappings.put('oversized', { storedId: 'stored', fingerprint: 'hash', pending: true, checkpoint: { turn: 2, text: 'x'.repeat(1_000_001) } }));
    assert.equal(mappings.get('oversized'), undefined, 'never poison a store that validates only on reopen');
    await mappings.close();
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})
