import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
import { isMainThread } from 'node:worker_threads'
import { createHomeGuard } from './home-guard.mjs'
import { homeEnvironment, providerHomeKeys } from './home-env.mjs'

// A config import protects import-time constants; setupFiles protects Vitest
// workers. A process-owned symbol survives Vitest's per-file module resets.
const key = Symbol.for('kamin.bridge.test-home')
if (!process[key]) {
  // userInfo ignores HOME/USERPROFILE, including an already isolated launcher.
  // The runner owns the before/after snapshot for its entire process tree.
  // Descendants inherit its live PID instead of repeatedly walking profiles.
  const owner = Number(process.env.BRIDGE_TEST_HOME_GUARD_PID)
  let guardedByParent = false
  if (Number.isSafeInteger(owner) && owner > 0 && (owner !== process.pid || !isMainThread)) {
    try {
      process.kill(owner, 0)
      guardedByParent = true
    } catch {
      /* A stale inherited marker must not disable the sentinel. */
    }
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-home-'))
  process[key] = { home }
  for (const name of providerHomeKeys) delete process.env[name]
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('XDG_')) delete process.env[name]
  }
  Object.assign(process.env, homeEnvironment(home))
  // libuv reads the process-wide OS environment, not a Worker's env copy.
  // Keep both default and named os imports consistent with that worker's home.
  if (!isMainThread) {
    os.homedir = () => (process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME) || home
    syncBuiltinESMExports()
  }
  fs.mkdirSync(process.env.XDG_RUNTIME_DIR, { mode: 0o700 })
  let assertRealHomeUnchanged
  try {
    assertRealHomeUnchanged = guardedByParent ? () => {} : createHomeGuard(os.userInfo().homedir)
  } catch (error) {
    fs.rmSync(home, { recursive: true, force: true })
    throw error
  }
  if (!guardedByParent) process.env.BRIDGE_TEST_HOME_GUARD_PID = String(process.pid)
  process.once('exit', () => {
    try {
      assertRealHomeUnchanged()
    } catch (error) {
      process.stderr.write(`${error.message}\n`)
      process.exitCode = 1
    } finally {
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}
