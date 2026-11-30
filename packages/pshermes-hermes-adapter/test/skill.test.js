import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { expandSkillRoots, mountSkillCatalog, runtimeSkillDirs } from '../src/skill-catalog.js'
import { appendSkillInvocations, invokedSkillNames, skillInstructions, withoutSkillGestures } from '../src/skill-invocation.js'

const skill = (name, extra = {}) => ({
  name,
  description: `${name} skill`,
  invocation: { modelInvocable: true, userInvocable: true },
  source: 'user-agents',
  provider: 'filesystem',
  resourceBase: { kind: 'directory', path: `C:/skills/${name}` },
  path: `C:/skills/${name}/SKILL.md`,
  content: `# ${name}\nBody for ${name}.`,
  ...extra,
})

const render = {
  isUserInvocable: value => value.invocation.userInvocable,
  renderSkillContent: value => `<skill_content name="${value.name}">\n${value.content}\n</skill_content>`,
}

function registry(entries) {
  const lookups = []
  return {
    lookups,
    get: async (name, options) => {
      lookups.push({ name, options })
      return entries.find(entry => entry.name === name)
    },
  }
}

test('the gesture grammar matches skill names and ignores paths and fractions', () => {
  assert.deepEqual(invokedSkillNames([{ type: 'text', text: '/diagnosing-bugs reproduce this' }]), ['diagnosing-bugs'])
  assert.deepEqual(invokedSkillNames([{ type: 'text', text: 'use /a then /b then /a' }]), ['a', 'b'])
  // Paths and fractions never match; a slash word is returned unvalidated (lookup decides).
  assert.deepEqual(invokedSkillNames([{ type: 'text', text: 'see C:/Users/x and 1/2' }]), [])
  assert.deepEqual(invokedSkillNames([{ type: 'text', text: 'and /not a skill' }]), ['not'])
  assert.deepEqual(invokedSkillNames([{ type: 'thinking', text: '/hidden' }, { type: 'image', text: '/also-hidden' }]), [])
  assert.deepEqual(invokedSkillNames(undefined), [])
})

test('requested skills become skill_content blocks in request order', async () => {
  const skills = registry([skill('alpha'), skill('beta')])
  const agent = { id: 'session-1' }
  const ctx = { get: name => name === 'skills' ? skills : undefined }
  const { instructions: blocks, names } = await skillInstructions(ctx, agent, [{ type: 'text', text: '/beta then /alpha' }], undefined,
    { cwd: 'C:/work', skill: render })
  assert.deepEqual(blocks, [
    '<skill_content name="beta">\n# beta\nBody for beta.\n</skill_content>',
    '<skill_content name="alpha">\n# alpha\nBody for alpha.\n</skill_content>',
  ])
  assert.deepEqual(names, ['beta', 'alpha'])
  assert.equal(withoutSkillGestures('/beta then /alpha', names), 'then')
  assert.deepEqual(skills.lookups.map(entry => entry.name), ['beta', 'alpha'])
  assert.equal(skills.lookups[0].options.scope, agent)
  assert.equal(skills.lookups[0].options.cwd, 'C:/work')
})

test('unknown and model-only skills are skipped without inventing a body', async () => {
  const skills = registry([skill('hidden', { invocation: { modelInvocable: true, userInvocable: false } })])
  const ctx = { get: () => skills }
  assert.deepEqual(await skillInstructions(ctx, {}, [{ type: 'text', text: '/missing /hidden' }], undefined, { skill: render }),
    { instructions: [], names: [] })
})

test('a composition without a skill registry sends the prompt unchanged', async () => {
  const ctx = { get: () => undefined }
  assert.deepEqual(await skillInstructions(ctx, {}, [{ type: 'text', text: '/alpha' }], undefined, { skill: render }),
    { instructions: [], names: [] })
  assert.deepEqual(await skillInstructions({}, {}, [{ type: 'text', text: '/alpha' }], undefined, { skill: render }),
    { instructions: [], names: [] })
})

test('a skill lookup failure surfaces instead of silently dropping the instruction', async () => {
  const ctx = {
    get: () => ({ get: async () => { throw new Error('registry exploded') } }),
    workingDirectory: { ensure: async () => 'C:/work' },
  }
  await assert.rejects(() => skillInstructions(ctx, {}, [{ type: 'text', text: '/alpha' }], undefined, { skill: render }),
    /registry exploded/)
})

test('runtime skill roots add only the directories the dsh defaults miss', () => {
  const env = { PI_CODING_AGENT_DIR: 'C:/pi-agent', LOCALAPPDATA: 'C:/local', HERMES_HOME: 'C:/hermes' }
  assert.deepEqual(runtimeSkillDirs('pi', 'C:/work', env).map(dir => join(dir)), [join('C:/pi-agent/skills'), join('C:/work/.pi/skills')])
  assert.deepEqual(runtimeSkillDirs('hermes', 'C:/work', env).map(dir => join(dir)), [join('C:/hermes/skills'), join('C:/work/.hermes/skills')])
  assert.deepEqual(runtimeSkillDirs('hermes', undefined, { LOCALAPPDATA: 'C:/local' }).map(dir => join(dir)), [join('C:/local/hermes/skills')])
})

test('the catalog registers into the Agent scope and is disposed with it', async () => {
  const plugins = []
  const registered = []
  const invalidations = []
  const agentCtx = {
    plugin(options) {
      plugins.push(options)
      // Cordis exposes a declared service to the plugin context only.
      options.apply({ skills: { registerProvider: create => { registered.push(create); return async () => {} } } })
      return { dispose: async () => { registered.length = 0 } }
    },
  }
  const ctx = { get: () => ({}) }
  class FileSystemSkillProvider {
    constructor(owner, control, config) {
      this.owner = owner
      this.config = config
      this.name = 'filesystem'
    }
  }
  const dispose = await mountSkillCatalog(ctx, agentCtx, { harness: 'hermes', cwd: 'C:/work',
    customSkillDirs: ['C:/extra'], load: async () => ({ FileSystemSkillProvider }) })
  assert.equal(plugins.length, 1)
  assert.equal(plugins[0].name, 'pshermes-skill-catalog')
  assert.deepEqual(plugins[0].inject, ['skills'])
  assert.equal(registered.length, 1)
  const provider = registered[0]({ signal: new AbortController().signal, invalidate: () => invalidations.push('x') })
  assert.equal(provider.config.includeDefaultRoots, true)
  assert.equal(provider.config.watch, false)
  assert.ok(provider.config.customSkillDirs.includes('C:/extra'))
  assert.ok(provider.config.customSkillDirs.some(dir => dir.includes('hermes') && dir.endsWith('skills')))
  assert.equal(typeof dispose, 'function')
  await dispose()
  assert.equal(registered.length, 0)
})

test('no registration happens without a skill registry or a scoped context', async () => {
  await assert.doesNotReject(() => mountSkillCatalog({}, { plugin() { throw new Error('must not mount') } }, { harness: 'pi',
    load: async () => ({}) }))
  await assert.doesNotReject(() => mountSkillCatalog({ get: () => ({}) }, undefined, { harness: 'pi', load: async () => ({}) }))
  assert.deepEqual(await mountSkillCatalog({ get: () => undefined }, { plugin() {} }, { harness: 'pi',
    load: async () => { throw new Error('must not load the provider') } }), undefined)
})

test('runtime roots are widened by one level so categorised libraries are readable', async () => {
  const roots = await expandSkillRoots(['C:/Users/eitab/AppData/Local/hermes/skills', 'C:/definitely-absent'])
  assert.ok(roots.includes('C:/Users/eitab/AppData/Local/hermes/skills'))
  assert.ok(roots.some(root => root.endsWith('apple')))
  assert.ok(roots.includes('C:/definitely-absent'))
})

test('a natively expanded gesture records no skill message with undefined text', () => {
  // Hermes expands the gesture itself, so there is no pshermes-rendered instruction to record.
  // Writing one with undefined text puts non-JSON data into the durable log.
  const appended = []
  appendSkillInvocations({ append: (type, data) => appended.push({ type, data }) },
    { gestures: ['cognitive-rhythm-writing'], instructions: [] })
  assert.deepEqual(appended, [])
})

test('each gesture records its own expansion, not the joined prompt', () => {
  const appended = []
  appendSkillInvocations({ append: (type, data) => appended.push(data) },
    { gestures: ['alpha', 'beta'], instructions: [] },
    [{ name: 'alpha', message: 'ALPHA BODY' }, { name: 'beta', message: 'BETA BODY' }])
  assert.deepEqual(appended.map(m => [m.source.name, m.content[0].text]),
    [['alpha', 'ALPHA BODY'], ['beta', 'BETA BODY']])
})
