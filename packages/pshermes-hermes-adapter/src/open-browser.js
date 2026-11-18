import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'

/**
 * Open a sign-in URL in the owner's own browser.
 *
 * The dashboard serves this from inside the Host, so the URL is handed to the OS handler rather
 * than to any embedded view: the authorization page is the provider's, not ours.
 */
export async function openOsBrowser(url) {
  const binary = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe')
    : process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open'
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  await promisify(execFile)(binary, args, { windowsHide: true, timeout: 10000 })
}
