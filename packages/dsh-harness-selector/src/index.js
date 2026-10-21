/**
 * pshermes Harness selector: proof-of-concept host half.
 *
 * Plain JavaScript on purpose: the installed dsh is a built install, and a
 * TypeScript plugin entry only loads where the launcher transpiles (source
 * launch), so a `.ts` entry here would fail on `dsh --profile <name>`.
 *
 * This step proves only that the plugin mounts into an existing dsh profile and
 * comes back out without disturbing ordinary chat. The mount is recorded to a
 * file because dsh's default log level keeps an info line off stdout.
 */

import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const name = 'pshermes-harness-selector'

/** Services this plugin needs before it activates. */
export const inject = []

const marker = join(tmpdir(), 'pshermes-poc-mount.log')

function record(line) {
  try {
    appendFileSync(marker, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // A missing mount record must not take the host down.
  }
}

/**
 * Mount the plugin.
 * @param ctx - the Cordis context handed to this plugin.
 * @param config - the profile row's config, unused for now.
 */
export function apply(ctx, config = {}) {
  record(`mounted pid=${process.pid} cwd=${process.cwd()} config=${JSON.stringify(config)}`)

  ctx.effect(() => {
    record('effect ready')
    return () => record('effect teardown')
  }, 'pshermes.harnessSelector.lifecycle')
}
