// Ending a process and everything it started: one mechanism for every place
// that stops a process tree (codex app-server, hooks, monitors, shells, the
// KaminIDE host and the test fixtures).
//
// Windows: `taskkill /PID <root> /T /F` walks the tree, but it waits on WMI.
// A healthy host answers in about two seconds; a host whose WMI does not
// answer fails after a minute or more ("timeout period expired") and ends
// nothing. So taskkill gets a deadline, and when it fails, cannot start or
// misses the deadline, the root is terminated directly (TerminateProcess, no
// WMI). A Node root's own children sit in its libuv job object and end with
// it; other descendants cannot be enumerated without WMI, so the verdict
// says the tree was not confirmed.
// POSIX: the root leads its own process group (spawned detached); the group
// gets SIGKILL and is confirmed empty when signalling it finds no process.
import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process'

/** A spawned child, or just a pid (`kill` and the exit fields are optional). */
export interface TreeRoot {
  readonly pid?: number | undefined
  readonly exitCode?: number | null | undefined
  readonly signalCode?: NodeJS.Signals | null | undefined
  kill?(signal?: NodeJS.Signals | number): boolean
}

export interface TreeEnd {
  /** Every process of the tree is confirmed ended. */
  tree: boolean
  /** `tree`: the tree killer ended it; `root`: only the root was terminated
   *  (its job children end with it); `gone`: there was nothing to end. */
  via: 'tree' | 'root' | 'gone'
  /** Why the tree is not confirmed. */
  reason?: string
}

export interface TreeKillOptions {
  /** How long the tree killer may take before the root is ended directly. */
  deadlineMs?: number
  /** Tests replace the tree killer. */
  spawn?: typeof nodeSpawn
  platform?: NodeJS.Platform
}

export const TREE_KILL_DEADLINE_MS = 3_000
const GROUP_POLL_MS = 25

function alive(root: TreeRoot): boolean {
  if (root.exitCode != null || root.signalCode != null) return false
  if (root.exitCode === null || root.signalCode === null) return true
  try {
    process.kill(root.pid!, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function terminateRoot(root: TreeRoot, signal: NodeJS.Signals = 'SIGKILL'): void {
  if (!root.pid || !alive(root)) return
  try {
    if (root.kill) root.kill(signal)
    else process.kill(root.pid, signal)
  } catch {
    /* exited meanwhile */
  }
}

/** Ends `root` and its descendants; resolves once the outcome is known. */
export function endProcessTree(root: TreeRoot, options: TreeKillOptions = {}): Promise<TreeEnd> {
  const pid = root.pid
  if (!pid) return Promise.resolve({ tree: false, via: 'gone', reason: 'the process has no pid' })
  const deadlineMs = options.deadlineMs ?? TREE_KILL_DEADLINE_MS
  if ((options.platform ?? process.platform) !== 'win32') return endGroup(root, pid, deadlineMs)
  // A gone root can no longer lead taskkill to its descendants (it walks
  // parent pids from a live root): nothing is left to end through it.
  if (root.exitCode != null || root.signalCode != null)
    return Promise.resolve({ tree: false, via: 'gone', reason: 'the process had already exited' })
  const spawn = options.spawn ?? nodeSpawn
  return new Promise<TreeEnd>((resolve) => {
    let settled = false
    let deadline: ReturnType<typeof setTimeout> | undefined
    const settle = (end: TreeEnd): void => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      resolve(end)
    }
    const fallback = (reason: string): void => {
      terminateRoot(root)
      settle({ tree: false, via: 'root', reason })
    }
    let killer: ReturnType<typeof nodeSpawn>
    try {
      killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } catch (error) {
      fallback(`taskkill could not start: ${String(error)}`)
      return
    }
    deadline = setTimeout(() => {
      try {
        killer.kill()
      } catch {
        /* already gone */
      }
      fallback(`taskkill did not finish in ${deadlineMs} ms`)
    }, deadlineMs)
    deadline.unref?.()
    killer.once('error', (error) => fallback(`taskkill could not start: ${error.message}`))
    killer.once('exit', (code) => {
      if (code === 0) settle({ tree: true, via: 'tree' })
      else fallback(`taskkill exited with ${code}`)
    })
  })
}

function groupEmpty(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

async function endGroup(root: TreeRoot, pid: number, deadlineMs: number): Promise<TreeEnd> {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // Not a group leader (spawned without `detached`), or already gone.
    const wasAlive = alive(root)
    terminateRoot(root)
    return wasAlive
      ? { tree: false, via: 'root', reason: 'the process does not lead its own group' }
      : { tree: false, via: 'gone' }
  }
  const until = Date.now() + deadlineMs
  while (!groupEmpty(pid)) {
    if (Date.now() >= until) return { tree: false, via: 'tree', reason: `the group outlived ${deadlineMs} ms` }
    await new Promise((resolve) => setTimeout(resolve, GROUP_POLL_MS))
  }
  return { tree: true, via: 'tree' }
}

/** The same mechanism, blocking: for test fixtures and exit paths that cannot
 *  wait for a promise. True when the tree is confirmed ended. */
export function endProcessTreeSync(
  pid: number | undefined,
  options: { deadlineMs?: number; spawnSync?: typeof nodeSpawnSync; platform?: NodeJS.Platform } = {},
): boolean {
  if (!pid) return false
  if ((options.platform ?? process.platform) !== 'win32') {
    try {
      process.kill(-pid, 'SIGKILL')
      return true
    } catch {
      terminateRoot({ pid })
      return false
    }
  }
  const run = options.spawnSync ?? nodeSpawnSync
  let status: number | null
  try {
    status = run('taskkill', ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: options.deadlineMs ?? TREE_KILL_DEADLINE_MS,
    }).status
  } catch {
    status = null
  }
  if (status === 0) return true
  terminateRoot({ pid })
  return false
}
