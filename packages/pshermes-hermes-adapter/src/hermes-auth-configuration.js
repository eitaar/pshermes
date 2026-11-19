import { fileURLToPath } from 'node:url'

/**
 * The managed ChatGPT route is an ordinary Hermes provider row.
 *
 * Hermes documents `key_cmd` as the way to mint a credential per request, so the provider is
 * configured natively and no provider plugin is installed. The command prints the shape Hermes
 * expects; it receives the configuration directory so it resolves the same credential store the
 * rest of pshermes uses.
 */
export function prepareHermesAuthentication(directory) {
  if (typeof directory !== 'string' || directory.includes('"')) throw new Error('Unsupported configuration directory')
  // The helper path is written into Hermes' native config, and Hermes keeps running that exact
  // string after the Host that projected it is gone. Deriving it from this module's own location
  // is what makes the deployed copy name itself: the Host loads the installed package, so the path
  // is the installed one, byte-identical on every later projection. An explicit override stays
  // available for a launcher that must name another installation.
  const helper = process.env.PSHERMES_AUTH_HELPER
    ?? fileURLToPath(new URL('./hermes-auth-helper.mjs', import.meta.url))
  if (helper.includes('"') || process.execPath.includes('"')) throw new Error('Unsupported executable path')
  const command = `"${process.execPath}" "${helper}" "${directory}"`
  return {
    directory,
    helper,
    command,
    /** The invocation Hermes runs for a managed entry; empty for entries that bring their own key. */
    keyCommandFor: entry => entry?.definition?.auth === 'chatgpt' ? command : '',
  }
}
