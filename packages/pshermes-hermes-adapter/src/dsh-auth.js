import { authError } from '@pshermes/provider/central-auth-store'

/**
 * A pshermes-managed reference answers from the active projection, exactly as the launcher's
 * injected child environment did. Only a projected name is ours, and never the SIWC reference:
 * everything else keeps the runtime's own resolution untouched.
 */
const projectedAnswer = (projected, reference) => typeof reference === 'string'
  && Object.hasOwn(projected ?? {}, reference)
  ? { value: projected[reference], source: 'pshermes-central' } : undefined

/**
 * Whether the native chain holds this reference as an explicitly stored value. Read per resolution
 * because stored values keep arriving while the Host runs; a mount-time snapshot would go stale.
 * A provider without `describe` (a fixture, or an older shim) cannot claim a stored value.
 */
async function hasStoredValue(describe, provider, reference) {
  if (typeof describe !== 'function') return false
  const info = await describe.call(provider, reference)
  return info?.configured === true && info.source === 'file'
}

/**
 * The launcher used to scrub managed keys from the ambient environment and merge the projected map
 * into the dsh child. A directly started dsh keeps its own environment instead, so a key that lives
 * only in the central `.env` would never reach the provider. Resolving at admission time answers
 * from the ACTIVE projection -- the same map the launcher injected -- and because it is read per
 * resolution rather than fixed at spawn, it follows an apply that swaps the snapshot.
 */
export function installDshManagedKeys(ctx, { environments }) {
  if (typeof environments !== 'function') throw authError('arguments-invalid')
  const credentials = ctx.get('credentials')
  if (!credentials || typeof credentials.resolve !== 'function') throw authError('credentials-unavailable')
  // `describe` is metadata-only and never returns the value; a stored file record outranks the
  // projection exactly as it outranked the launcher's injected environment variable.
  const originalDescribe = credentials.describe
  const originalResolve = credentials.resolve
  const descriptor = Object.getOwnPropertyDescriptor(credentials, 'resolve')
  let disposed = false
  const resolve = async function (reference, ...args) {
    // A wrapper installed after us can keep delegating here; answer nothing once we are disposed.
    if (disposed) return originalResolve.call(this, reference, ...args)
    const answer = projectedAnswer(environments(), reference)
    // A value the owner stored natively after mount is the current authority, not something to
    // shadow. Adopt the delegation only while the stored record still backs it: an unset landing
    // between the describe and the delegate would otherwise answer from an ambient fallback.
    if (answer !== undefined && await hasStoredValue(originalDescribe, credentials, reference)) {
      const stored = await originalResolve.call(this, reference, ...args)
      if (stored?.source === 'file') return stored
    }
    return answer ?? originalResolve.call(this, reference, ...args)
  }
  credentials.resolve = resolve
  ctx.effect(() => () => {
    disposed = true
    if (Object.getOwnPropertyDescriptor(credentials, 'resolve')?.value !== resolve) return
    if (descriptor) Object.defineProperty(credentials, 'resolve', descriptor)
    else delete credentials.resolve
  }, 'pshermes-dsh.managed-keys')
}
