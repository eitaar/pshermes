import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { prepareHermesAuthentication } from '../src/hermes-auth-configuration.js'

const entry = model => ({ model, name: model, capabilities: { contextWindow: 272000 },
  definition: { auth: 'chatgpt' } })

async function publish(t) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'pshermes-hermes-home-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const entries = [entry('gpt-6-sol')]
  const configuration = await prepareHermesAuthentication(directory, entries, entries[0])
  return { directory, configuration, entries, home: configuration.home }
}

test('a served turn rewriting config.yaml does not block the next publish', async t => {
  const { configuration, entries, home } = await publish(t)
  fs.mkdirSync(home, { recursive: true })
  for (const write of configuration.writes) {
    fs.mkdirSync(join(write.file, '..'), { recursive: true })
    fs.writeFileSync(write.file, write.content)
  }
  // Hermes normalises its own config.yaml whenever it serves a turn.
  fs.writeFileSync(join(home, 'config.yaml'), JSON.stringify({ model: {}, normalised: true }))
  const again = await prepareHermesAuthentication(home.replace(/[\\/]generated[\\/]hermes-chatgpt$/, ''), entries, entries[0])
  const config = again.writes.find(write => write.file.endsWith('config.yaml'))
  assert.match(config.content, /gpt-6-sol/)
})

test('a plugin file pshermes installs is still guarded against outside edits', async t => {
  const { configuration, entries, home } = await publish(t)
  fs.mkdirSync(home, { recursive: true })
  for (const write of configuration.writes) {
    fs.mkdirSync(join(write.file, '..'), { recursive: true })
    fs.writeFileSync(write.file, write.content)
  }
  fs.writeFileSync(join(home, 'plugins/model-providers/pshermes-siwc/__init__.py'), '# edited by hand\n')
  await assert.rejects(prepareHermesAuthentication(home.replace(/[\\/]generated[\\/]hermes-chatgpt$/, ''), entries, entries[0]),
    /changed outside central configuration/)
})
