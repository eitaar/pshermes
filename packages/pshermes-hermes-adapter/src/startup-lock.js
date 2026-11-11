import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { authError } from './central-auth-store.js'
import { systemBootId } from './central-auth.js'

const NL = String.fromCharCode(10)

/**
 * One pshermes per canonical configuration directory.
 *
 * The lock records who holds it, so a second start can tell a live holder from the
 * remains of a crash, an aborted sign-in or an earlier boot. Those remnants are always
 * free to take: there is nothing to audit about a process that no longer exists.
 */
export async function openStartupLock(directory) {
  const root = join(directory, '.pshermes-startup')
  const path = join(root, 'lock')
  const marker = join(path, 'owner')
  const nonce = randomUUID()

  const readHolder = async () => (await readFile(marker, 'utf8').catch(() => '')).split(NL)

  const holderAlive = async () => {
    const [, pid] = await readHolder()
    const holder = Number(pid)
    if (!Number.isSafeInteger(holder) || holder <= 0) return false
    try { process.kill(holder, 0); return true }
    catch (error) { return error.code !== 'ESRCH' }
  }

  return {
    nonce,
    async acquire() {
      await mkdir(root, { recursive: true, mode: 0o700 })
      for (let attempt = 0; ; attempt += 1) {
        try { await mkdir(path, { mode: 0o700 }); break }
        catch (error) {
          if (error.code !== 'EEXIST') throw authError('lock-failed')
          if (await holderAlive()) throw authError('owner-busy')
          if (attempt > 1) throw authError('lock-failed')
          // Claim by rename: only one start can move the remains, so a lock a winner
          // already took is never the one removed.
          const claim = `${path}.stale-${process.pid}-${Date.now()}`
          try { await rename(path, claim) } catch { continue }
          await rm(claim, { recursive: true, force: true })
        }
      }
      const boot = await systemBootId().catch(() => 'unknown')
      await writeFile(marker, [nonce, process.pid, boot, ''].join(NL), { mode: 0o600 })
      return nonce
    },
    async release() {
      const [owner] = await readHolder()
      if (owner === nonce) await rm(path, { recursive: true, force: true })
    },
  }
}
