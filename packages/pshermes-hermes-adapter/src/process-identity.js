import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { authError } from './central-auth-store.js'

const run = promisify(execFile)
const windowsIdentity = value => Number.isSafeInteger(value?.pid) && value.pid > 0
  && typeof value.started === 'string' && /^[0-9]{1,24}$/.test(value.started)
  && typeof value.bootId === 'string' && /^[0-9]{1,24}$/.test(value.bootId)

export async function inspectSystemDescendant(pid, ancestor) {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid <= 0 || !windowsIdentity(ancestor)) throw authError('owner-unknown')
  const script = `$ErrorActionPreference='Stop'; $handles=New-Object 'System.Collections.Generic.List[System.Diagnostics.Process]'; try {`
    + `$boot=(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks.ToString(); if($boot -ne '${ancestor.bootId}'){exit 1}; `
    + `$current=[System.Diagnostics.Process]::GetProcessById(${pid}); $ceiling=[long]::MaxValue; $seen=@{}; `
    + `for($i=0;$i -lt 64;$i++){ $handles.Add($current); $null=$current.Handle; $start=$current.StartTime.ToUniversalTime().Ticks; `
    + `if($seen.ContainsKey($current.Id) -or $start -gt $ceiling){exit 1}; $seen[$current.Id]=$true; $ceiling=$start; `
    + `if($i -eq 0){$actual=@{pid=${pid};started=$start.ToString();bootId=$boot}}; `
    + `if($current.Id -eq ${ancestor.pid}){if($start.ToString() -ne '${ancestor.started}'){exit 1}; $actual|ConvertTo-Json -Compress; exit 0}; `
    + `$row=Get-CimInstance Win32_Process -Filter "ProcessId=$($current.Id)"; if(!$row -or $row.ParentProcessId -eq 0){exit 1}; `
    + `$current=[System.Diagnostics.Process]::GetProcessById($row.ParentProcessId) }; exit 1 `
    + `} finally {foreach($held in $handles){$held.Dispose()}}`
  try {
    const { stdout } = await run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout: 10000, windowsHide: true })
    const identity = JSON.parse(stdout)
    if (!windowsIdentity(identity) || identity.pid !== pid) throw authError('owner-unknown')
    return identity
  } catch { throw authError('owner-unknown') }
}

/** Keep a Windows process handle open through taskkill so its PID cannot be recycled. */
export async function terminateSystemProcessTree(identity) {
  if (process.platform !== 'win32' || !windowsIdentity(identity) || identity.pid === process.pid) throw authError('owner-unknown')
  const script = `$ErrorActionPreference='Stop'; try {$p=[System.Diagnostics.Process]::GetProcessById(${identity.pid})} catch [System.ArgumentException] {exit 0}; `
    + `try {$null=$p.Handle; if($p.StartTime.ToUniversalTime().Ticks.ToString() -ne '${identity.started}'){exit 0}; `
    + `$boot=(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks.ToString(); if($boot -ne '${identity.bootId}'){exit 0}; `
    + `$info=New-Object System.Diagnostics.ProcessStartInfo; $info.FileName="$env:SystemRoot\\System32\\taskkill.exe"; `
    + `$info.Arguments='/PID ${identity.pid} /T /F'; $info.UseShellExecute=$false; $info.CreateNoWindow=$true; `
    + `$killer=[System.Diagnostics.Process]::Start($info); try {if(!$killer.WaitForExit(5000)){$killer.Kill(); $killer.WaitForExit(); exit 1}; `
    + `$p.Refresh(); if($killer.ExitCode -ne 0 -and !$p.HasExited){exit 1}} finally {$killer.Dispose()}; exit 0 `
    + `} finally {$p.Dispose()}`
  try {
    await run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout: 10000, windowsHide: true })
  } catch { throw authError('owner-unknown') }
}

/** One fresh OS snapshot for a lifecycle transaction; never reused across transactions. */
export async function inspectSystemProcesses(pids) {
  if (process.platform !== 'win32' || !Array.isArray(pids) || !pids.length
    || pids.some(pid => !Number.isSafeInteger(pid) || pid <= 0)) throw authError('owner-unknown')
  pids = [...new Set(pids)]
  if (pids.length > 1024) {
    const snapshot = new Map()
    for (let offset = 0; offset < pids.length; offset += 1024) {
      for (const [pid, value] of await inspectSystemProcesses(pids.slice(offset, offset + 1024))) snapshot.set(pid, value)
    }
    return snapshot
  }
  const script = `$ErrorActionPreference='Stop'; $result=@{}; `
    + `$boot=(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks.ToString(); `
    + `foreach($id in @(${pids.join(',')})){$p=$null; try {`
    + `try {$p=[System.Diagnostics.Process]::GetProcessById($id); $null=$p.Handle} catch [System.ArgumentException] {$result[$id.ToString()]=$null; continue}; `
    + `$started=$p.StartTime.ToUniversalTime().Ticks.ToString(); $p.Refresh(); `
    + `if($p.HasExited){$result[$id.ToString()]=$null}else{$result[$id.ToString()]=@{pid=$id;started=$started;bootId=$boot}} `
    + `} finally {if($p){$p.Dispose()}}}; $result|ConvertTo-Json -Depth 4 -Compress`
  try {
    const { stdout } = await run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout: 5000, windowsHide: true })
    const values = JSON.parse(stdout)
    if (!values || Object.keys(values).length !== pids.length || pids.some(pid => !Object.hasOwn(values, pid)
      || (values[pid] !== null && (!windowsIdentity(values[pid]) || values[pid].pid !== pid)))) throw authError('owner-unknown')
    return new Map(pids.map(pid => [pid, values[pid]]))
  } catch { throw authError('owner-unknown') }
}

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
