import { join } from 'node:path'
import { createCentralAuth } from './central-auth.js'
import { authError } from './central-auth-store.js'
import { openOsBrowser } from './account-cli.js'

function display(status) {
  return { generation: status.generation, active: status.active, state: status.state,
    registrations: status.registrations.map(({ id, label, pending, connected, remoteRevocation }) =>
      ({ id, label, pending, connected, remoteRevocation })) }
}

export function installDashboardService(ctx, { directory }, {
  createAuth = createCentralAuth, openBrowser = openOsBrowser,
} = {}) {
  const respond = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
  for (const operation of ['login', 'logout']) ctx.effect(() => ctx.connection.fetch.register({
    path: `/api/pshermes/dashboard/auth/${operation}`, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        return respond({ error: 'Expected application/json' }, 415)
      }
      let input
      try { input = await request.json() }
      catch { return respond({ error: 'Invalid JSON' }, 400) }
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => operation !== 'login' || key !== 'consent')
        || (operation === 'login' && input.consent !== true)) {
        return respond({ error: operation === 'login' ? 'Explicit consent is required' : 'Expected an empty JSON object' }, 400)
      }
      try {
        const auth = await createAuth({ directory: join(directory, '.pshermes-auth') })
        const before = await auth.status()
        // The transaction checks this generation; a concurrent change is never retried.
        const status = operation === 'login'
          ? await auth.login({ expectedGeneration: before.generation, onAuthorization: async url => {
            const parsed = new URL(url)
            if (parsed.origin !== 'https://auth.openai.com' || parsed.pathname !== '/api/accounts/authorize'
              || parsed.username || parsed.password) throw authError('provider-invalid')
            await openBrowser(url)
          } })
          : await auth.logout({ expectedGeneration: before.generation })
        return respond(display(status))
      } catch (error) {
        if (error?.code === 'auth/adoption-required') {
          return respond({ error: 'Authentication changed in another operation. Reload and try again.' }, 409)
        }
        if (error?.code === 'auth/login-busy') return respond({ error: 'A sign-in is already in progress. Try again after it finishes.' }, 409)
        if (error?.code === 'auth/registration-missing') return respond({ error: 'No active registration. Reload the authentication status.' }, 409)
        return respond({ error: 'Authentication operation failed. Please try again.' }, 500)
      }
    },
  }), `pshermes-dashboard.auth-${operation}`)
}
