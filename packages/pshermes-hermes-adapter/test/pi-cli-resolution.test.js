import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { piChildArgs, resolvePiCli } from '../src/pi-rpc.js'
const mk = async (version, withCli) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pi-root-'))
  await fs.writeFile(join(root, 'current-version'), version)
  if (withCli) {
    const cli = join(root, 'releases', version, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle')
    await fs.mkdir(cli, { recursive: true })
    await fs.writeFile(join(cli, 'cli.js'), '')
  }
  return root
}
test('a pruned configured release is skipped for an installed one', async () => {
  const pruned = await mk('1.4.0', false)
  const installed = await mk('1.5.2', true)
  const cli = await resolvePiCli({ cliPath: join(pruned, 'gone.js'), roots: [pruned, installed] })
  assert.equal(cli, join(installed, 'releases', '1.5.2', 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js'))
})
test('a configured cliPath that exists wins', async () => {
  const installed = await mk('1.5.2', true)
  const direct = join(installed, 'releases', '1.5.2', 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')
  assert.equal(await resolvePiCli({ cliPath: direct, roots: [] }), direct)
})
test('no usable install refuses', async () => {
  const pruned = await mk('1.4.0', false)
  await assert.rejects(() => resolvePiCli({ roots: [pruned] }), /1\.4\.0 or newer/)
})

test('every pshermes observer is named where a managed child will load it', () => {
  const route = { provider: 'openai', model: 'gpt-6-luna' }
  const plain = piChildArgs({ cli: 'pi.js', sessionId: 's', modelRoute: route })
  const managed = piChildArgs({ cli: 'pi.js', sessionId: 's', modelRoute: route, centralAuthentication: true })
  const extensionsOf = args => args.flatMap((value, index) => value === '--extension' ? [args[index + 1]] : [])
  const observers = extensionsOf(plain)
  // A managed child loads only what follows --no-extensions, so both observers must be there.
  const managedExtensions = extensionsOf(managed)
  for (const observer of observers) assert.ok(managedExtensions.includes(observer), `${observer} must load in a managed child`)
  assert.ok(managed.indexOf('--no-extensions') < managed.indexOf(observers[0]), 'observers come after the flag')
  assert.match(managedExtensions.at(-1), /pi-auth-extension\.js$/)
  assert.equal(plain.includes('--no-extensions'), false)
})
