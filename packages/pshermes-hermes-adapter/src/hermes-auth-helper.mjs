import { openHermesAuthentication } from './native-auth.js'

// Hermes' key_cmd contract: one line, either a bare token or JSON with `access_token` and an
// optional `expires_in`/`expiresOn`. A short expiry re-mints the credential often enough that a
// revoked registration is noticed on the next turn rather than when the token finally lapses.
const MAX_EXPIRY_SECONDS = 300

try {
  if (process.argv.length !== 3 || process.stdout.isTTY) throw new Error('Invalid private helper invocation')
  const authority = await openHermesAuthentication(process.argv[2])
  const credential = await authority.admit()
  const remaining = Math.floor((credential.expiresAt - Date.now()) / 1000)
  if (!Number.isFinite(remaining) || remaining <= 0) throw new Error('Credential already expired')
  process.stdout.write(JSON.stringify({ access_token: credential.accessToken,
    expires_in: Math.min(remaining, MAX_EXPIRY_SECONDS) }) + String.fromCharCode(10))
} catch {
  // Never print provider errors or credentials.
  process.stderr.write('Managed authentication refused' + String.fromCharCode(10))
  process.exitCode = 1
}
