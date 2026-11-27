import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { open, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Stage beside the target, with private permissions before writing any content. The caller owns the rename. */
export async function stagePrivateFile(target, content) {
  const file = join(dirname(target), `.pshermes-${randomUUID()}.tmp`)
  const handle = await open(file, 'wx', 0o600)
  try {
    try {
      if (process.platform === 'win32') {
        const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
        const { stdout } = await run(join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { windowsHide: true })
        const sid = stdout.match(/S-1-[0-9-]+/)?.[0]
        if (!sid) throw Error('Cannot resolve current Windows user')
        await run(join(system32, 'icacls.exe'), [file, '/inheritance:r', '/grant:r', `*${sid}:(F)`], { windowsHide: true })
      }
      await handle.writeFile(content, 'utf8')
      await handle.sync()
    } finally { await handle.close() }
    return file
  } catch (error) {
    await rm(file, { force: true })
    throw error
  }
}
