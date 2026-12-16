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
import { endProcessTree, TREE_KILL_DEADLINE_MS } from '../../shared/process-tree'

/** node-pty's system-ConPTY agent (lib/windowsPtyAgent.js), the members used. */
interface ConptyAgent {
  _useConptyDll: boolean
  _innerPid: number
  _pty: number
  _ptyNative: { kill(id: number, useConptyDll: boolean): void }
  _inSocket: { destroy(): void }
  _conoutSocketWorker: { dispose(): void; _worker?: { once(event: 'exit', listener: () => void): void } }
  onError(listener: () => void): unknown
}
interface NativeTerminal {
  _agent?: ConptyAgent
  _close?: () => void
  /** The output socket; `ready_datapipe` once the CLI process is connected. */
  _socket?: { once(event: 'ready_datapipe', listener: () => void): void }
}

let nodePtyModule: Promise<typeof import('node-pty')> | undefined
const ended = new WeakMap<IPty, Promise<void>>()

/** The native module, loaded once. */
export function loadNodePty(): Promise<typeof import('node-pty')> {
  return (nodePtyModule ??= import('node-pty'))
}

/** Resolves once the PTY's processes are gone and its handles released. */
export function ptyEnded(pty: IPty): Promise<void> {
  return ended.get(pty) ?? Promise.resolve()
}

/** Take over kill and exit of a PTY node-pty just spawned. Test doubles of
 *  node-pty are left as they are: only its own terminals have this state. */
export function ownPty<T extends IPty>(pty: T): T {
  if (ended.has(pty)) return pty
  const native = pty as T & NativeTerminal
  const kind = (pty as { constructor?: { name?: string } }).constructor?.name
  const agent = native._agent
  if (kind === 'WindowsTerminal' && agent && !agent._useConptyDll && typeof agent._ptyNative?.kill === 'function')
    ended.set(pty, ownConpty(pty, agent, native))
  else if (kind === 'UnixTerminal' && Number.isSafeInteger(pty.pid) && pty.pid > 1) ended.set(pty, ownGroup(pty))
  return pty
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

function ownConpty(pty: IPty, agent: ConptyAgent, native: NativeTerminal): Promise<void> {
  const workerGone = new Promise<void>((resolve) => {
    const worker = agent._conoutSocketWorker._worker
    if (worker) worker.once('exit', resolve)
    else resolve()
  })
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
  return Promise.all([exited, workerGone])
    .then(() => stopping)
    .then(() => undefined)
}

async function stopConpty(agent: ConptyAgent, native: NativeTerminal, release: () => void): Promise<void> {
  // A kill right after spawn: the CLI starts once the output worker connects
  // (or the launch fails, which node-pty reports as the exit). Then stop it.
  if (agent._innerPid <= 0)
    await new Promise<void>((resolve) => {
      native._socket?.once('ready_datapipe', () => resolve())
      agent.onError(() => resolve())
    })
  native._close?.()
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

const consoleListAgent = () => createRequire(import.meta.url).resolve('node-pty/lib/conpty_console_list_agent')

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
