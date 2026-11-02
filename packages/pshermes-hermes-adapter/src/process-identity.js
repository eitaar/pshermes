import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { authError } from './central-auth-store.js'

const run = promisify(execFile)

/** null means OS-confirmed exit; inspection failures must never mean dead. */
export async function inspectSystemProcess(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw authError('owner-unknown')
  if (process.platform === 'win32') {
    const script = `$ErrorActionPreference='Stop'; try {$p=[System.Diagnostics.Process]::GetProcessById(${pid})} catch [System.ArgumentException] {'null'; exit 0}; `
      + `$started=$p.StartTime.ToUniversalTime().Ticks.ToString(); $boot=(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks.ToString(); `
      + `$p.Refresh(); if($p.HasExited){'null'}else{@{pid=${pid};started=$started;bootId=$boot}|ConvertTo-Json -Compress}; $p.Dispose()`
    const { stdout } = await run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout: 5000, windowsHide: true })
    try { return JSON.parse(stdout) } catch { throw authError('owner-unknown') }
  }
  if (process.platform === 'linux') {
    const bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
    let stat
    try { stat = await readFile(`/proc/${pid}/stat`, 'utf8') }
    catch (error) { if (error.code === 'ENOENT') return null; throw error }
    // The parenthesized command may contain spaces and ')'; field 22 is starttime.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)
    if (['Z', 'X', 'x'].includes(fields[0])) return null
    if (!/^[0-9]+$/.test(fields[19]) || !bootId) throw authError('owner-unknown')
    return { pid, started: fields[19], bootId }
  }
  throw authError('owner-unknown')
}
