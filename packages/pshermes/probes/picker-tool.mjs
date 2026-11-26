import assert from 'node:assert/strict'
import { appendFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const inject = ['tools', 'profileContext']
export async function apply(ctx) {
  const home = process.env.HOME
  assert.equal(await readFile(join(home, 'picker-fixture'), 'utf8'), 'isolated picker')
  assert.equal(resolve(ctx.profileContext.dir), join(home, 'dsh', 'profiles', 'web'))
  ctx.tools.register({
    name: 'fixture_tick', description: 'Run the offline picker fixture.', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      await appendFile(join(home, 'tick-count'), 'tick\n')
      return process.env.PROBE_TICK
    },
  })
}
