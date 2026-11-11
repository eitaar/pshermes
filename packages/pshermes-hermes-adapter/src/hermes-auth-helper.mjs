import { openHermesAuthentication } from './native-auth.js'

try {
  if (process.argv.length !== 3 || process.stdout.isTTY) throw new Error('Invalid private helper invocation')
  const authority = await openHermesAuthentication(process.argv[2])
  // The helper hands over one credential and exits. There is no settlement step: the
  // request outcome belongs to the harness that makes it, not to pshermes.
  process.stdout.write(JSON.stringify(await authority.admit()) + String.fromCharCode(10))
} catch {
  // Never print provider errors or credentials.
  process.stderr.write('Managed authentication refused' + String.fromCharCode(10))
  process.exitCode = 1
}
