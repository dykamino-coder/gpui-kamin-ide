import type { ChildProcess } from 'child_process'
import { endProcessTree } from '../../../process-tree'

const TREE_KILL_MS = 15_000
const GRACE_MS = 3_000
const FORCE_MS = 2_000

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null

/** Resolves true once the process has exited, false after `ms`. */
function waitForExit(child: ChildProcess, ms: number): Promise<boolean> {
  if (exited(child)) return Promise.resolve(true)
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      child.off('exit', done)
      resolve(exited(child))
    }
    const timer = setTimeout(done, ms)
    child.once('exit', done)
  })
}

/** Ends the monitor's shell and everything it started; true only when all of
 *  it is gone. An end that reached the shell alone does not count: the program
 *  may live on. */
export async function endMonitorProcess(child: ChildProcess): Promise<boolean> {
  if (!child.pid || exited(child)) return true
  if (process.platform === 'win32') {
    const { tree } = await endProcessTree(child, { deadlineMs: TREE_KILL_MS })
    return tree && waitForExit(child, FORCE_MS)
  }
  const asked = await endProcessTree(child, { groupSignal: 'SIGTERM', deadlineMs: GRACE_MS })
  const { tree } = asked.tree ? asked : await endProcessTree(child, { deadlineMs: FORCE_MS })
  return (tree || exited(child)) && waitForExit(child, FORCE_MS)
}
