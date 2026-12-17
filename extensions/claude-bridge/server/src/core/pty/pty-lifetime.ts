// The one owner of a native PTY's lifetime, for every place that spawns one
// (engine CLIs through pty-launch.ts, the admin terminal, the usage probe):
// spawn → exit or kill → console helper finished → native close → process
// tree gone → sockets and output worker released. `ptyEnded` says when.
//
// node-pty 1.2.0-beta.19 (pinned) leaves this to chance on Windows:
// - WindowsPtyAgent.kill() forks its console-list helper and closes the
//   pseudoconsole at once; the helper attaches to a closed console and gets
//   nothing, so the console's processes are never ended by it.
// - WindowsTerminal.kill() waits for the first output byte: a CLI that never
//   printed is never killed.
// - A natural exit keeps the conin socket and the conout worker thread, and
//   with them every console-attached descendant of the shell.
// On POSIX kill() signals only the leader; members of its group that ignore
// SIGHUP outlive the session.
import { fork } from 'node:child_process'
import { createRequire } from 'node:module'
import type { IPty } from 'node-pty'
import { trackPty } from './active-ptys'
import { endProcessTree, TREE_KILL_DEADLINE_MS } from '@kamin/bridge-host/process-tree'
import { errorLog, warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.pty-lifetime')

/** node-pty's system-ConPTY agent (lib/windowsPtyAgent.js), the members used. */
interface ConptyAgent {
  _useConptyDll: boolean
  _innerPid: number
  _pty: number
  _ptyNative: { kill(id: number, useConptyDll: boolean): void }
  _inSocket: { destroy(): void }
  _conoutSocketWorker: { dispose(): void; _worker: { once(event: 'exit', listener: () => void): void } }
  onError(listener: () => void): unknown
}
interface NativeTerminal {
  _agent: ConptyAgent
  _close: () => void
  /** The output socket; `ready_datapipe` once the CLI process is connected. */
  _socket: { once(event: 'ready_datapipe', listener: () => void): void }
}

/** Every private member of node-pty's WindowsTerminal the owner relies on, with
 *  its type. Checked as a whole before the owner takes a terminal over. */
export const CONPTY_MEMBERS = {
  _close: 'function',
  '_socket.once': 'function',
  '_agent._useConptyDll': 'boolean',
  '_agent._innerPid': 'number',
  '_agent._pty': 'number',
  '_agent._ptyNative.kill': 'function',
  '_agent._inSocket.destroy': 'function',
  '_agent._conoutSocketWorker.dispose': 'function',
  '_agent._conoutSocketWorker._worker.once': 'function',
  '_agent.onError': 'function',
} as const
const CONSOLE_LIST_AGENT = 'node-pty/lib/conpty_console_list_agent'

/** The members of `CONPTY_MEMBERS` (and node-pty's console-list helper) that
 *  this node-pty does not have; empty when the owner can take the terminal. */
export function missingConptyMembers(pty: object): string[] {
  const missing = Object.entries(CONPTY_MEMBERS)
    .filter(([path, type]) => typeof path.split('.').reduce<unknown>((at, key) => (at as never)?.[key], pty) !== type)
    .map(([path]) => path)
  try {
    consoleListAgent()
  } catch {
    missing.push(CONSOLE_LIST_AGENT)
  }
  return missing
}

let nodePtyModule: Promise<typeof import('node-pty')> | undefined
/** `tree`: the PTY's processes are gone. `handles`: and this process has
 *  released its sockets and output worker (node-pty drains output for 1 s). */
interface Ends {
  tree: Promise<void>
  handles: Promise<void>
}
const ended = new WeakMap<IPty, Ends>()

/** The native module, loaded once. */
export function loadNodePty(): Promise<typeof import('node-pty')> {
  return (nodePtyModule ??= import('node-pty'))
}

/** Resolves once the PTY's processes are gone and its handles released. */
export function ptyEnded(pty: IPty): Promise<void> {
  return ended.get(pty)?.handles ?? Promise.resolve()
}

/** The bound on the end of the tree after the exit: the console list or the
 *  group sweep, each bounded by the tree-kill deadline. */
export const PTY_END_BOUND_MS = TREE_KILL_DEADLINE_MS + 2_000

/** What every stop waits for: the owner has ended the PTY's process tree, at
 *  most `bound`. A missed bound is logged with what was stopped; the stop then
 *  goes on. The release of this process's own handles is not waited for. */
export function awaitPtyEnd(pty: Pick<IPty, 'pid'>, what: string, bound = PTY_END_BOUND_MS): Promise<void> {
  const end = ended.get(pty as IPty)?.tree
  if (!end) return Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  const missed = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      warnLog('PTY lifetime: process tree not confirmed ended within the bound', { what, pid: pty.pid, bound })
      resolve()
    }, bound)
    timer.unref?.()
  })
  return Promise.race([end, missed]).finally(() => clearTimeout(timer))
}

/** Take over kill and exit of a PTY node-pty just spawned. Test doubles of
 *  node-pty are left as they are: only its own terminals have this state. */
export function ownPty<T extends IPty>(pty: T): T {
  if (ended.has(pty)) return pty
  const kind = (pty as { constructor?: { name?: string } }).constructor?.name
  if (kind === 'WindowsTerminal') {
    const missing = missingConptyMembers(pty)
    if (missing.length === 0) {
      const native = pty as T & NativeTerminal
      if (!native._agent._useConptyDll) ended.set(pty, ownConpty(pty, native._agent, native))
    } else {
      // A node-pty update moved what the owner relies on: node-pty's own kill
      // stays, and with it the leaks the owner closes (see the header).
      errorLog('PTY lifetime: node-pty internals changed; using its plain kill', { missing })
    }
  } else if (kind === 'UnixTerminal' && Number.isSafeInteger(pty.pid) && pty.pid > 1) {
    const tree = ownGroup(pty)
    ended.set(pty, { tree, handles: tree })
  }
  return trackPty(pty, ended.get(pty)?.handles)
}

function ownGroup(pty: IPty): Promise<void> {
  const leader = pty.pid
  const signalLeader = pty.kill.bind(pty)
  // node-pty starts the CLI with setsid: it leads its own process group.
  pty.kill = (signal?: string) => {
    try {
      process.kill(-leader, (signal ?? 'SIGHUP') as NodeJS.Signals)
    } catch {
      signalLeader(signal)
    }
  }
  return new Promise((resolve) => {
    pty.onExit(() => {
      // What the session left in its group has no terminal any more.
      void endProcessTree({ pid: leader }).then(() => resolve())
    })
  })
}

function ownConpty(pty: IPty, agent: ConptyAgent, native: NativeTerminal): Ends {
  const workerGone = new Promise<void>((resolve) => agent._conoutSocketWorker._worker.once('exit', resolve))
  const exited = new Promise<void>((resolve) => pty.onExit(() => resolve()))
  let released = false
  // Closing conin and the conout pipe ends the console's remaining clients.
  const release = () => {
    if (released) return
    released = true
    try {
      agent._inSocket.destroy()
    } catch {
      /* already closed */
    }
    agent._conoutSocketWorker.dispose()
  }
  void exited.then(release)
  let stopping: Promise<void> | undefined
  // Not deferred to the first output byte, and the same stop however often asked.
  pty.kill = () => {
    stopping ??= stopConpty(agent, native, release)
  }
  // A stop lists and ends the console's processes before the exit it causes.
  const tree = exited.then(() => stopping).then(() => undefined)
  return { tree, handles: Promise.all([tree, workerGone]).then(() => undefined) }
}

async function stopConpty(agent: ConptyAgent, native: NativeTerminal, release: () => void): Promise<void> {
  // A kill right after spawn: the CLI starts once the output worker connects
  // (or the launch fails, which node-pty reports as the exit). Then stop it.
  if (agent._innerPid <= 0)
    await new Promise<void>((resolve) => {
      native._socket.once('ready_datapipe', () => resolve())
      agent.onError(() => resolve())
    })
  native._close()
  const shell = agent._innerPid
  if (shell <= 0) {
    release()
    return
  }
  // The list is taken while the console still exists, by a helper that has
  // detached from it before the console closes.
  const pids = await consoleProcesses(shell)
  try {
    agent._ptyNative.kill(agent._pty, false)
  } catch {
    /* the shell's exit already closed it */
  }
  for (const pid of pids) {
    try {
      process.kill(pid)
    } catch {
      /* ended by the console close */
    }
  }
  release()
}

function consoleListAgent(): string {
  return createRequire(import.meta.url).resolve(CONSOLE_LIST_AGENT)
}

/** Every process attached to the shell's console, listed by node-pty's own
 *  helper (one console per process, so it runs in a child process). */
function consoleProcesses(shell: number): Promise<number[]> {
  return new Promise((resolve) => {
    let pids = [shell]
    let helper: ReturnType<typeof fork>
    try {
      helper = fork(consoleListAgent(), [String(shell)], {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
    } catch {
      resolve(pids)
      return
    }
    // A helper that hangs must not keep the console open for good.
    const guard = setTimeout(() => helper.kill(), TREE_KILL_DEADLINE_MS)
    guard.unref()
    helper.on('message', (message) => {
      const list = (message as { consoleProcessList?: unknown } | null)?.consoleProcessList
      if (Array.isArray(list) && list.every((pid) => Number.isSafeInteger(pid) && pid > 0))
        pids = [...new Set([shell, ...(list as number[])])].filter((pid) => pid !== helper.pid)
    })
    const done = () => {
      clearTimeout(guard)
      resolve(pids)
    }
    helper.once('exit', done)
    helper.once('error', done)
  })
}
