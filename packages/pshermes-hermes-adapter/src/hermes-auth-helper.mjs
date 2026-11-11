import { openHermesAuthentication } from './native-auth.js'

let authority
let receipt
try {
  if (process.argv.length !== 3 || process.stdout.isTTY) throw new Error('Invalid private helper invocation')
  authority = await openHermesAuthentication(process.argv[2])
  receipt = await authority.begin()
  process.stdout.write(JSON.stringify(receipt) + '\n')
  let input = ''
  for await (const chunk of process.stdin) {
    input += chunk
    if (Buffer.byteLength(input) > 4096) throw new Error('Invalid settlement')
    if (input.endsWith('\n')) break
  }
  const command = JSON.parse(input)
  if (Object.keys(command).sort().join() !== 'operation,requestId' || command.requestId !== receipt.requestId
    || !['finish', 'uncertain'].includes(command.operation)) throw new Error('Invalid settlement')
  await authority[command.operation](receipt.requestId)
  receipt = undefined
  process.stdout.write('{"ok":true}\n')
} catch {
  if (receipt) await authority.uncertain(receipt.requestId).catch(() => {})
  // A dead executor fences even a failed uncertainty write; never print provider errors or receipts.
  process.stderr.write('Managed authentication refused\n')
  process.exitCode = 1
}
