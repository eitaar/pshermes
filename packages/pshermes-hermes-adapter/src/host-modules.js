import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// shortcut: installed dsh CLI entry point, use a Host resolver if SDK hosting is added.
// Reuse the Host instances: a second dsh-scope copy mints incompatible symbols.
export async function hostModule(name, entry = process.argv[1], options) {
  const require = createRequire(entry)
  return import(pathToFileURL(require.resolve(name, options)))
}
