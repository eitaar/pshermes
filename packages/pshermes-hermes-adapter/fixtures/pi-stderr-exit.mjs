// A Pi CLI stand-in that fails the way a real one does: it explains itself on stderr and exits
// before the RPC handshake. Used to keep the exit refusal's own diagnostics under test.
process.stderr.write('Warning: some startup noise\nError: Unknown provider "work". Use --list-models\n')
process.exit(1)
