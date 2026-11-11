import { spawn } from 'node:child_process'
import { join } from 'node:path'

/** Transaction-scoped, read-only OS helper. EOF closes it; no credentials cross this pipe. */
export function createWindowsAclChecker(sid) {
  if (!/^S-1-[0-9-]+$/.test(sid)) throw new Error('Windows permission inspection failed')
  const script = `$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.Encoding]::UTF8; [Console]::OutputEncoding=[Text.Encoding]::UTF8; `
    + `while($null -ne ($line=[Console]::ReadLine())) { try { $items=ConvertFrom-Json -InputObject $line; `
    + `if($items.Count -lt 1){throw 'empty'}; foreach($item in $items){ `
    + `if($item.directory){$a=[IO.Directory]::GetAccessControl($item.path)}else{$a=[IO.File]::GetAccessControl($item.path)}; `
    + `$r=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])); `
    + `if(!$a.AreAccessRulesProtected -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne '${sid}' -or $r.Count -ne 1){throw 'acl'}; `
    + `if($r[0].IdentityReference.Value -ne '${sid}' -or $r[0].AccessControlType -ne 'Allow' -or ([int]$r[0].FileSystemRights -band 2032127) -ne 2032127){throw 'acl'} }; `
    + `[Console]::WriteLine('1') } catch { [Console]::WriteLine('0') } }`
  const child = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let pending, failure, closed = false, closing = false, buffer = ''
  let queue = Promise.resolve()
  const fail = () => {
    failure ??= new Error('Windows permission inspection failed')
    if (pending) { clearTimeout(pending.timer); pending.reject(failure); pending = undefined }
  }
  child.on('error', fail)
  child.stdin.on('error', fail)
  child.stderr.resume()
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    if (buffer.length > 64) { fail(); child.kill(); return }
    const end = buffer.indexOf('\n')
    if (end < 0) return
    const response = buffer.slice(0, end).replace(/\r$/, '')
    buffer = buffer.slice(end + 1)
    if (!pending || response !== '1' || buffer) { fail(); return }
    clearTimeout(pending.timer)
    pending.resolve()
    pending = undefined
  })
  const exited = new Promise(resolve => child.once('close', () => { closed = true; fail(); resolve() }))
  // A shared checker must not pin the event loop while idle; a check re-refs it.
  child.unref()
  child.stdin.unref?.()
  child.stdout.unref?.()
  child.stderr.unref?.()
  return {
    check(entries) {
      const result = queue.then(() => {
        if (failure || closing) throw failure ?? new Error('Windows permission inspection closed')
        child.ref()
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { fail(); child.kill() }, 5000)
          pending = { resolve, reject, timer }
          child.stdin.write(JSON.stringify(entries.map(({ path, info }) => ({ path, directory: info.isDirectory() }))) + '\n',
            error => { if (error) fail() })
        })
      })
      result.finally(() => { if (!closed) child.unref() }).catch(() => {})
      queue = result.catch(() => {})
      return result
    },
    async close() {
      closing = true
      if (closed) return
      child.stdin.end()
      const kill = setTimeout(() => child.kill(), 1000)
      let timer
      try {
        await Promise.race([exited, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Windows permission checker exit unconfirmed')), 5000)
        })])
      } finally { clearTimeout(kill); clearTimeout(timer) }
    },
  }
}
