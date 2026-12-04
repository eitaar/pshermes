/**
 * Packaging regression for the installable root bundle.
 *
 * `dsh plugin add <git url>` installs the repository root and nothing else, so
 * the root manifest has to be the whole product: both bundle layers, both
 * plugin packages shipped inside it, and no dependency the registry cannot
 * serve. These checks read manifests only; the Git install itself is verified
 * by docs/install.md.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (dir, file = 'package.json') => JSON.parse(readFileSync(join(dir, file), 'utf8'))
const rootManifest = read(root)
const sessionDir = join(root, 'packages', 'pshermes-session')
const adapterDir = join(root, 'packages', 'pshermes-hermes-adapter')
const providerDir = join(root, 'packages', 'pshermes')
const session = read(sessionDir)
const adapter = read(adapterDir)
const provider = read(providerDir)

/** Source files below a directory, as absolute paths. */
function sources(dir) {
  const found = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...sources(path))
    else if (entry.name.endsWith('.js')) found.push(path)
  }
  return found
}

test('the root bundle mounts the session row before the adapter row', () => {
  const patches = rootManifest.dsh?.bundle?.patch
  assert.deepEqual(patches, [
    'packages/pshermes-session/dsh-layer.yml',
    'packages/pshermes-hermes-adapter/dsh-layer.yml',
  ])
  const layer = file => readFileSync(join(root, file), 'utf8')
  assert.match(layer(patches[0]), /id: pshermes-session\r?\n\s+name: '@pshermes\/session'/)
  assert.match(layer(patches[1]), /id: pshermes-hermes-adapter\r?\n\s+name: '@pshermes\/hermes-adapter'/)
})

test('the root bundle ships its plugin packages from this repository', () => {
  for (const [name, dir] of [['@pshermes/session', sessionDir], ['@pshermes/hermes-adapter', adapterDir]]) {
    assert.match(rootManifest.dependencies?.[name] ?? '', /^file:/, `${name} must not come from a registry`)
    assert.equal(read(dir).name, name)
    assert.ok(rootManifest.files?.some(file => file.startsWith(`packages/${dir === sessionDir ? 'pshermes-session' : 'pshermes-hermes-adapter'}/`)),
      `${name} must be packed inside the root package`)
  }
  for (const [dir, manifest] of [[sessionDir, session], [adapterDir, adapter], [providerDir, provider]]) {
    for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
      if (name.startsWith('@pshermes/')) assert.match(spec, /^file:/, `${dir}: ${name} is unpublished`)
    }
  }
})

test('the root bundle declares every runtime dependency of its packages', () => {
  // pnpm links the file: siblings without installing what they depend on, so the root manifest is
  // what puts yaml, hono, openid-client and @pshermes/provider where the shipped modules import them.
  const target = (fromDir, spec) => resolve(spec.startsWith('file:') ? fromDir : root, spec.replace(/^file:/, ''))
  for (const [dir, manifest] of [[sessionDir, session], [adapterDir, adapter], [providerDir, provider]]) {
    for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
      const declared = rootManifest.dependencies?.[name]
      assert.ok(declared !== undefined, `${manifest.name} needs ${name}`)
      if (spec.startsWith('file:')) assert.equal(target(root, declared), target(dir, spec), `${manifest.name} needs ${name}`)
      else assert.equal(declared, spec, `${manifest.name} needs ${name}`)
    }
  }
})

test('every packed path exists and no install-time build runs', () => {
  for (const file of rootManifest.files ?? []) assert.ok(existsSync(join(root, file)), `missing ${file}`)
  for (const script of ['prepare', 'prepack', 'install', 'postinstall']) {
    assert.equal(rootManifest.scripts?.[script], undefined, `a Git install must not run ${script}`)
    assert.equal(adapter.scripts?.[script], undefined, `a Git install must not run ${script}`)
  }
})

test('the adapter ships the browser half its row mounts', () => {
  assert.equal(adapter.dsh?.client?.platform, 'web')
  const client = adapter.exports?.['./client']
  assert.equal(typeof client, 'string')
  assert.ok(statSync(join(adapterDir, client)).isFile())
  // dsh keys the browser module table by the mounted row name, which is the package name.
  assert.match(readFileSync(join(adapterDir, client), 'utf8'), new RegExp(`id: '${adapter.name}'`))
})

test('the adapter imports only provider subpaths the provider exports', () => {
  const imported = new Set()
  for (const source of sources(adapterDir)) {
    for (const [, subpath] of readFileSync(source, 'utf8').matchAll(/from '@pshermes\/provider\/([^']+)'/g)) imported.add(subpath)
  }
  assert.ok(imported.size > 0, 'the adapter imports the provider')
  for (const subpath of imported) assert.ok(provider.exports?.[`./${subpath}`], `@pshermes/provider/${subpath} is not exported`)
})
