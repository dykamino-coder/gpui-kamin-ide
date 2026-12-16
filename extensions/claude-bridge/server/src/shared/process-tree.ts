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
// gets SIGKILL by default. Signal 0 checks when the group is empty.
import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process'
import { readFile, readdir, readlink } from 'node:fs/promises'
import { registeredTimers } from '../../../packages/runtime/registered-timers.js'

const { clearTimeout, setTimeout } = registeredTimers('shared.process-tree')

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
  /** POSIX background shells request a graceful stop of their group. */
  groupSignal?: 'SIGTERM' | 'SIGKILL'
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
  if ((options.platform ?? process.platform) !== 'win32') return endGroup(root, pid, deadlineMs, options.groupSignal)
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

// When Node itself is PID 1, orphaned zombies can keep kill(-pgid, 0)
// positive forever. Only trust a complete, stable view of the PID namespace.
// This exceptional path never runs under the standard tini entrypoint.
async function onlyAdoptedZombies(group: number, until: number): Promise<boolean> {
  try {
    if ((await readlink('/proc/self')) !== '1') return false
    const mounts = await readFile('/proc/self/mounts', 'utf8')
    if (!/^\S+ \/proc proc /m.test(mounts) || mounts.includes('hidepid=')) return false
    const list = async () => (await readdir('/proc')).filter((name) => /^\d+$/.test(name))
    const pids = await list()
    if (pids.length > 512) return false
    let found = false
    for (let i = 0; i < pids.length; i += 16) {
      if (Date.now() >= until) return false
      const rows = await Promise.all(pids.slice(i, i + 16).map((id) => readFile(`/proc/${id}/stat`, 'utf8')))
      for (const row of rows) {
        // comm may itself contain spaces, newlines and closing parentheses.
        const end = row.lastIndexOf(') ')
        const fields = row.slice(end + 2).split(' ', 19)
        if (end < 0 || fields.length < 18 || !/^\d+$/.test(fields[2]!)) return false
        if (Number(fields[2]) !== group) continue
        // A zombie leader can still have other threads that are running.
        if (fields[0] !== 'Z' || fields[1] !== '1' || fields[17] !== '1') return false
        found = true
      }
    }
    if (!found) return false
    const current = await list()
    return Date.now() < until && current.length === pids.length && current.every((id, i) => id === pids[i])
  } catch {
    return false
  }
}

function groupEmpty(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

async function endGroup(
  root: TreeRoot,
  pid: number,
  deadlineMs: number,
  signal: NodeJS.Signals = 'SIGKILL',
): Promise<TreeEnd> {
  try {
    process.kill(-pid, signal)
  } catch {
    // Not a group leader (spawned without `detached`), or already gone.
    const wasAlive = alive(root)
    terminateRoot(root, signal)
    return wasAlive
      ? { tree: false, via: 'root', reason: 'the process does not lead its own group' }
      : { tree: false, via: 'gone' }
  }
  const until = Date.now() + deadlineMs
  // Most killed groups disappear on the first event loop turn.
  let delay = 1
  let inspect = process.platform === 'linux' && process.pid === 1
  while (!groupEmpty(pid)) {
    if (inspect && delay === GROUP_POLL_MS && !alive(root)) {
      inspect = false
      if (await onlyAdoptedZombies(pid, until)) return { tree: true, via: 'tree' }
    }
    const remaining = until - Date.now()
    if (remaining <= 0) return { tree: false, via: 'tree', reason: `the group outlived ${deadlineMs} ms` }
    await new Promise((resolve) => setTimeout(resolve, Math.min(delay, remaining)))
    delay = Math.min(delay * 2, GROUP_POLL_MS)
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
