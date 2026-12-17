import '../../packages/test-support/setup.mjs'
import os from 'node:os'

// The server also stores logs, certificates and database state beneath cwd.
// Vitest's fork owns this directory; source and fixture imports use file URLs.
// Move before importing product code so those constants cannot target checkout.
process.chdir(os.homedir())

// Each Vitest fork owns a database. Keep its native thread pool inside that
// fixture's budget instead of multiplying the machine-wide default per fork.
process.env.OCB_DUCKDB_THREADS = '1'
