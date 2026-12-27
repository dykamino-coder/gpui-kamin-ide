// A dedicated executor can repeat this matrix under its usual build load.
// Keep the original suite timeouts. Never retry a failure into a pass.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import '../test-prerequisites.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const pty = createRequire(import.meta.url)('node-pty/package.json').version
const probe = process.argv[2] === '--probe'
if (process.argv.length !== (probe ? 3 : 2)) throw new Error('Usage: npm run test:load [-- --probe]')
for (const run of probe ? ['probe'] : ['serial', 'parallel-1', 'parallel-2', 'parallel-3']) {
  console.log(JSON.stringify({ run, node: process.version, pty, platform: process.platform }))
  const child = spawnSync(
    process.execPath,
    ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.load.config.mjs'],
    {
      cwd: root,
      env: { ...process.env, BRIDGE_LOAD_RUN: run },
      stdio: 'inherit',
    },
  )
  if (child.error) throw child.error
  if (child.status !== 0) process.exitCode = 1
  if (child.signal) break
}
