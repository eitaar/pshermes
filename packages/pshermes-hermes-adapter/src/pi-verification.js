import { randomUUID } from 'node:crypto'
import { startPi } from './pi-rpc.js'

const timedOut = Symbol('timed out')

/** A verification child must not outlive its probe, whichever way the probe ends. */
const bounded = (promise, milliseconds) => {
  let timer
  return Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(timedOut), milliseconds) })])
    .finally(() => clearTimeout(timer))
}

/** A child that arrives after the deadline still owns a process: closing it is this function's job. */
const disposeLate = async client => {
  try { await client?.closeAndWait() } catch { /* an unconfirmed exit must not hang the Host */ }
}

/**
 * Confirm the published Pi configuration loads, without inference and without a conversation.
 *
 * The apply transaction cannot spawn for itself: `start()` waits for `waitForApply()`, which only
 * resolves when that transaction ends. So this runs after release, on a throwaway child that reads
 * `get_state` and is closed — no session row, no mount, no prompt anywhere in the path.
 */
export async function verifyPiSpawn({ cwd, modelRoute, environment, agentDir, cliPath, managedRoot,
  // A managed child cannot activate without pi-runtime's admit()/preflight() identity injection
  // (pi-runtime.js:195 is the only PSHERMES_PI_EXPECTED_IDENTITY writer), and `get_state` needs no
  // credential. So this proves "the projected config loads", not "the managed credential authorizes";
  // the admission pin contract still guards real conversations at their own admission.
  centralAuthentication = false, spawn, timeout = 30000 }) {
  let client
  let verified = false
  const opening = (spawn ?? startPi)({ cwd, sessionId: randomUUID(), modelRoute,
    environment, ...(agentDir ? { agentDir } : {}), ...(cliPath ? { cliPath } : {}),
    ...(managedRoot ? { managedRoot } : {}), centralAuthentication })
  try {
    client = await bounded(opening, timeout)
    // Losing the race does not cancel a spawn, so the deadline hands us whatever arrives later.
    if (client === timedOut) { opening.then(disposeLate, () => {}); return false }
    const state = await bounded(client.request('get_state'), timeout)
    // The projected model is the claim: a child that loaded anything else has not verified it.
    verified = state !== timedOut && state?.model?.id === modelRoute.model && state.model.provider === modelRoute.provider
  } catch { verified = false }
  // An unconfirmed exit leaves the hold standing: the alternative is clearing on a guess. Bounded
  // too: this call holds the work lease, so a hung close would refuse every later apply.
  try { if (await bounded(client?.closeAndWait?.() ?? Promise.resolve(), timeout) === timedOut) return false }
  catch { return false }
  return verified
}
