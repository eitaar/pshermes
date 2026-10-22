import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// shortcut: installed dsh CLI entry point, use a Host resolver if SDK hosting is added.
// Reuse the Host instances: a second dsh-scope copy mints incompatible symbols.
export async function hostModule(name) {
  const require = createRequire(process.argv[1])
  return import(pathToFileURL(require.resolve(name)))
}
