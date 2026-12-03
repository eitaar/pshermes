import assert from 'node:assert/strict'
import { appendFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const inject = ['tools', 'profileContext']
export async function apply(ctx) {
  const home = process.env.HOME
  assert.equal(await readFile(join(home, 'picker-fixture'), 'utf8'), 'isolated picker')
  assert.equal(resolve(ctx.profileContext.dir), join(home, 'dsh', 'profiles', 'web'))
  if (process.env.PROBE_RING_UI === '1') {
    ctx.on('session/event', (session, event) => {
      if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
        const input = event.data.usage?.inputTokens ?? event.data.stream?.findLast(e => e.chunk?.type === 'usage')?.chunk.usage.inputTokens
        return appendFile(join(home, 'meter-inputs.jsonl'), JSON.stringify([session.id, event.data.turn, input]) + '\n')
      }
    }, { global: true })
  }
  ctx.tools.register({
    name: 'fixture_tick', description: 'Run the offline picker fixture.', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      await appendFile(join(home, 'tick-count'), 'tick\n')
      return process.env.PROBE_TICK
    },
  })
}
