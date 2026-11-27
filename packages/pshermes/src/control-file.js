import { lstat, readFile, realpath, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { stagePrivateFile } from './private-file.js'

/**
 * The provider publishes where it listens and with which admin key; the Host reads it per request.
 * Both sides check the same shape, so the contract lives beside its writer.
 */
const filename = '.pshermes-provider-host.json'

/** The directory must be one this user owns and cannot be redirected through a link. */
async function checkDirectory(directory) {
  const stat = await lstat(directory)
  if (!stat.isDirectory() || await realpath(directory) !== resolve(directory) ||
      (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o022)))) throw Error('Unsafe provider directory')
}

/** A new port and key on every launch. Neither belongs in browser state or harness environments. */
export async function publishProviderHost(directory, port, key) {
  await checkDirectory(directory)
  const target = join(directory, filename)
  const file = await stagePrivateFile(target, JSON.stringify({ port, key }))
  try { await rename(file, target) } finally { await rm(file, { force: true }) }
}

/** The published handle, validated so a stale or rewritten file cannot redirect a request. */
export async function readHandle(directory) {
  await checkDirectory(directory)
  const file = join(directory, filename)
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > 512 || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw new Error('Unsafe control file')
  const { port, key } = JSON.parse(await readFile(file, 'utf8'))
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof key !== 'string' || !/^[\w-]{43}$/.test(key)) throw new Error('Invalid control file')
  return { origin: `http://127.0.0.1:${port}`, key }
}
