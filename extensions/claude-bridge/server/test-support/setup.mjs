import '../../packages/test-support/setup.mjs'
import os from 'node:os'

// The server also stores logs, certificates and database state beneath cwd.
// Vitest's fork owns this directory; source and fixture imports use file URLs.
// Move before importing product code so those constants cannot target checkout.
process.chdir(os.homedir())
