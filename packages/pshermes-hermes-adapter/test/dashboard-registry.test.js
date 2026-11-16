import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Document } from 'yaml'
import { validateRegistryDraft, parseRegistryDocument } from '../src/model-configuration.js'

// Mirrors docs/examples/central-models.yml with installation paths replaced.
const registry = () => ({
  version: 1,
  providers: { example: { baseUrl: 'https://api.example.invalid/v1', api: 'openai-completions', apiKeyEnv: 'EXAMPLE_API_KEY' } },
  models: { 'example/basic-v1': { provider: 'example', model: 'example-model', name: 'Example model',
    capabilities: { input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: [] } } },
  defaults: { pi: 'example/basic-v1', hermes: 'example/basic-v1', dsh: 'example/basic-v1' },
  runtimes: { pi: { directory: '/srv/pi' }, hermes: { directory: '/srv/hermes' }, dsh: { configFile: '/srv/dsh/cordis.patch.yml' } },
})
const secrets = { EXAMPLE_API_KEY: 'fixture-secret' }

test('validateRegistryDraft returns the per-runtime entries of a valid registry', () => {
  const entries = validateRegistryDraft(registry(), secrets)
  assert.equal(entries.hermes.length, 1)
  assert.equal(entries.hermes[0].id, 'example/basic-v1')
})

test('validateRegistryDraft rejects a default that is ineligible for its runtime', () => {
  const draft = registry()
  draft.models['example/basic-v1'].exclude = ['hermes']
  assert.throws(() => validateRegistryDraft(draft, secrets),
    /Model configuration: defaults\.hermes: default must reference an enabled eligible model/)
})

test('parseRegistryDocument round-trips a document preserving comments', () => {
  const source = '# copied outside Git\nversion: 1\nproviders:\n  example:\n    # resolved only from the adjacent .env\n    apiKeyEnv: EXAMPLE_API_KEY\n'
  const document = parseRegistryDocument(source)
  assert(document instanceof Document)
  assert.equal(String(document), source)
})
