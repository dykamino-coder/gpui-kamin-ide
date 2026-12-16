import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
import { isMainThread } from 'node:worker_threads'
import { createHomeGuard } from './home-guard.mjs'
import { installHomeWriteGuard } from './home-write-guard.mjs'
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
  // Keep sibling worker homes shallow: nested TEMP/HOME chains can exceed the
  // Windows path limit in native SQLite fixtures, even with a fresh profile.
  const temporaryRoot = (guardedByParent && process.env.BRIDGE_TEST_ISOLATED_ROOT) || os.tmpdir()
  fs.mkdirSync(temporaryRoot, { recursive: true })
  const home = fs.mkdtempSync(path.join(temporaryRoot, 'h-'))
  process[key] = { home }
  for (const name of providerHomeKeys) delete process.env[name]
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('XDG_')) delete process.env[name]
  }
  Object.assign(process.env, homeEnvironment(home))
  // Git for Windows shares its first Bash /tmp mount. Keep that private
  // runner-owned directory alive until all workers and their children exit.
  if (!guardedByParent) process.env.TMP = process.env.TEMP
  // libuv reads the process-wide OS environment, not a Worker's env copy.
  // Keep both default and named os imports consistent with that worker's home.
  if (!isMainThread) {
    os.homedir = () => (process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME) || home
    syncBuiltinESMExports()
  }
  fs.mkdirSync(process.env.XDG_RUNTIME_DIR, { mode: 0o700 })
  fs.mkdirSync(process.env.TMPDIR, { mode: 0o700 })
  const realHome = os.userInfo().homedir
  let violation
  // Runner caches are shared with workers, but stay inside this run's private
  // tree. Each worker still gets its own HOME beneath that tree.
  const isolatedRoot = guardedByParent ? process.env.BRIDGE_TEST_ISOLATED_ROOT || home : home
  process.env.BRIDGE_TEST_ISOLATED_ROOT = isolatedRoot
  // The Vitest coordinator loads and deletes a bundled config in node_modules.
  // Only workers execute product/test code; guard those before their imports.
  // npm uses node_modules/.bin/vitest; direct launches use vitest/vitest.mjs.
  const vitestCoordinator =
    /[\\/]vitest(?:\.[cm]?js|\.cmd)?$/.test(process.argv[1] || '') && !process.env.VITEST_WORKER_ID
  if (!vitestCoordinator) {
    installHomeWriteGuard(realHome, isolatedRoot, (error) => {
      violation = error
    })
  }
  let assertRealHomeUnchanged
  try {
    // CI owns a clean runner. Locally the owner's concurrent CLI activity must
    // not be attributed to this test run; the write interceptor remains active.
    assertRealHomeUnchanged = guardedByParent || !process.env.CI ? () => {} : createHomeGuard(realHome)
  } catch (error) {
    fs.rmSync(home, { recursive: true, force: true })
    throw error
  }
  if (!guardedByParent) process.env.BRIDGE_TEST_HOME_GUARD_PID = String(process.pid)
  process.once('exit', () => {
    try {
      if (violation) throw violation
      assertRealHomeUnchanged()
    } catch (error) {
      process.stderr.write(`${error.stack}\n`)
      process.exitCode = 1
    } finally {
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}
