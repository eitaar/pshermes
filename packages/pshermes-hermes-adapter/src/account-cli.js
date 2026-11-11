import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isAbsolute, join } from 'node:path'
import { createCentralAuth } from './central-auth.js'
import { authError } from './central-auth-store.js'
import { withStoppedOwnership } from './host-lifecycle.js'

const publicCodes = new Set(['arguments-invalid', 'consent-required', 'cancelled', 'owner-busy', 'owner-lost',
  'owner-unknown', 'cutover-required', 'boot-changed', 'store-invalid', 'store-missing', 'unsafe-path',
  'registration-missing', 'identity-mismatch', 'adoption-required', 'provider-invalid', 'operation-failed', 'reauth-required'])

async function openAuthorization(url) {
  const binary = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe')
    : process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open'
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  await promisify(execFile)(binary, args, { windowsHide: true, timeout: 10000 })
}

function display(status) {
  return { state: status.state, active: status.active,
    registrations: status.registrations.map(({ id, label, pending, connected, remoteRevocation }) => ({ id, label, pending, connected, remoteRevocation })),
    ...(status.remoteRevocation === undefined ? {} : { remoteRevocation: status.remoteRevocation }) }
}

export async function runAccountCommand({ operation, directory, registrationId, consent = false }, {
  createAuth = createCentralAuth, openBrowser = openAuthorization, write = console.log, signal,
} = {}) {
  try {
    if (!['status', 'login', 'logout'].includes(operation) || typeof directory !== 'string' || !isAbsolute(directory)
      || (registrationId !== undefined && (typeof registrationId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(registrationId)))
      || (operation === 'status' && (registrationId !== undefined || consent))) throw authError('arguments-invalid')
    if (signal?.aborted) throw authError('cancelled')
    if (operation === 'login' && !consent) throw authError('consent-required')
    return await withStoppedOwnership(directory, async ({ guard, nonce }) => {
      await guard.assertAccountOperation(nonce, { operation, registrationId })
      const auth = await createAuth({ directory: join(directory, '.pshermes-auth') })
      const before = await auth.status()
      let status = before
      if (operation === 'login') {
        write('Signing in to ChatGPT for pshermes. Access credentials are shared only with managed runtimes; background inference remains disabled. Authorization URLs and tokens are not printed.')
        status = await auth.login({ registrationId, expectedGeneration: before.generation, signal,
          onAuthorization: async url => {
            if (signal?.aborted) throw authError('cancelled')
            const parsed = new URL(url)
            if (parsed.origin !== 'https://auth.openai.com' || parsed.pathname !== '/api/accounts/authorize' || parsed.username || parsed.password) throw authError('provider-invalid')
            await openBrowser(url)
          } })
      } else if (operation === 'logout') {
        status = await auth.logout({ registrationId, expectedGeneration: before.generation, signal })
      }
      const result = display(status)
      write(JSON.stringify(result))
      return result
    }, { operation, registrationId, consent })
  } catch (error) {
    const candidate = signal?.aborted ? 'cancelled' : String(error?.code ?? '').replace(/^auth\//, '')
    const code = publicCodes.has(candidate) ? candidate : 'operation-failed'
    throw authError(code)
  }
}

export async function runAccountCli(args) {
  const [operation, ...rest] = args
  const options = { operation }
  for (let i = 0; i < rest.length; i++) {
    const argument = rest[i]
    if (argument === '--consent' && options.consent === undefined) options.consent = true
    else if (argument === '--config-dir' || argument === '--registration') {
      const key = argument === '--config-dir' ? 'directory' : 'registrationId'
      if (options[key] !== undefined || !rest[i + 1] || rest[i + 1].startsWith('--')) throw authError('arguments-invalid')
      options[key] = rest[++i]
    } else throw authError('arguments-invalid')
  }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try { return await runAccountCommand(options, { signal: controller.signal }) }
  finally { process.off('SIGINT', cancel); process.off('SIGTERM', cancel) }
}
