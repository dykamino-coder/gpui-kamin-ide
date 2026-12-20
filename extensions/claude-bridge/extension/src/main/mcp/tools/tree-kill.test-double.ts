// Test double for the Windows tree killer (`taskkill /PID <root> /T /F`).
// The real tool waits on the host's WMI service: healthy hosts answer in about
// two seconds, a host with a stuck WMI in a minute with "timeout period
// expired". Tests of the shell must not depend on that, so they replace only
// this tool, keeping its contract: it ends the root and every process of its
// tree and exits 0, or exits 128 when the root is gone. The tree is the set of
// pids the test programs register in TREE_PIDS_ENV (they know their children;
// the double does not walk parent pids). Never part of the product bundle.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import type * as ChildProcess from 'node:child_process'

export const TREE_PIDS_ENV = 'KAMIN_TEST_TREE_PIDS'
const file = path.join(os.tmpdir(), `kamin-test-tree-${process.pid}.txt`)
fs.rmSync(file, { force: true })

/** Environment for a test program: it appends each child's pid to this file. */
export function treeEnv(): Record<string, string> {
  return { [TREE_PIDS_ENV]: file }
}

/** The line a test program runs after spawning `child`. */
export const REGISTER_CHILD = `require('fs').appendFileSync(process.env.${TREE_PIDS_ENV}, child.pid + '\\n');`

function end(pid: number): boolean {
  try { process.kill(pid); return true } catch { return false }
}

/** A `spawn` that answers `taskkill` with the double and runs everything else for real. */
export function withTreeKillDouble(real: typeof ChildProcess, delayMs = 0): typeof ChildProcess.spawn {
  return ((command: string, args: readonly string[], options: object) => {
    if (command !== 'taskkill') return real.spawn(command, args as string[], options as ChildProcess.SpawnOptions)
    const killer = new EventEmitter()
    const pidAt = args.findIndex(arg => arg.toLowerCase() === '/pid')
    const root = Number(args[pidAt + 1])
    setTimeout(() => {
      const registered = fs.existsSync(file)
        ? fs.readFileSync(file, 'utf8').split('\n').map(Number).filter(pid => pid > 0) : []
      // Used once: a pid is never ended again after the tree it belonged to.
      fs.rmSync(file, { force: true })
      for (const pid of registered) end(pid)
      killer.emit('exit', end(root) ? 0 : 128, null)
    }, delayMs)
    return killer
  }) as typeof ChildProcess.spawn
}
