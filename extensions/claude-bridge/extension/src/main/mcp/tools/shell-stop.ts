import { spawn, type ChildProcess } from 'node:child_process'
import { endProcessTree, TREE_KILL_DEADLINE_MS } from '@kamin/bridge-host/process-tree'
import { windowsJobRunner } from '@kamin/bridge-host/main/mcp/tools/windows-job-runner'

// Ending the runner closes its Windows Job Object, including MSYS descendants
// whose original parent has already exited. Never infer ownership from a pid.
const jobs = new WeakSet<ChildProcess>()

export function spawnBackground(shell: string, argv: string[], tool: string, env: NodeJS.ProcessEnv, cwd?: string): ChildProcess {
  const runner = windowsJobRunner()
  const child = spawn(runner ?? shell, runner ? [shell, ...argv] : argv, {
    stdio: ['ignore', 'pipe', 'pipe'],
    // PowerShell may exit before executing -Command with DETACHED_PROCESS.
    detached: process.platform !== 'win32' || (!runner && tool !== 'PowerShell'),
    windowsHide: true,
    env,
    cwd,
  })
  if (runner) jobs.add(child)
  return child
}

function stopJob(child: ChildProcess): boolean {
  if (!jobs.has(child)) return false
  try { return child.kill('SIGKILL') } catch { return false }
}

export function disposeBackgroundProcess(child: ChildProcess): void {
  if (child.exitCode == null && child.signalCode == null && !stopJob(child)) void endProcessTree(child)
}

const stopping = new WeakMap<ChildProcess, Promise<void>>()

const DRAIN_MS = 500
type Drained = (closed: boolean) => void
const draining = new WeakMap<ChildProcess, Drained[]>()

/** Exit can precede the last pipe reads. Share the same bounded wait between
 * BashOutput and KillShell when descendants inherit the shell's pipes. */
export function afterBackgroundDrain(child: ChildProcess, finish: Drained): void {
  const pending = draining.get(child)
  if (pending) { pending.push(finish); return }
  const pipes = [child.stdout, child.stderr].filter(pipe => pipe && !pipe.readableEnded && !pipe.destroyed)
  if (!pipes.length) return finish(true)
  const callbacks = [finish]
  draining.set(child, callbacks)
  const done = (closed: boolean) => {
    clearTimeout(timer)
    child.off('close', onClose)
    draining.delete(child)
    for (const callback of callbacks) callback(closed)
  }
  const onClose = () => done(true)
  const timer = setTimeout(() => {
    for (const pipe of pipes) (pipe as { unref?: () => void }).unref?.()
    done(false)
  }, DRAIN_MS)
  child.once('close', onClose)
}

/** Wait for the exit event that also updates BashOutput. A sent signal alone
 * is no proof that the shell has stopped. Concurrent callers share one stop. */
export function stopBackgroundProcess(child: ChildProcess): Promise<void> {
  const active = stopping.get(child)
  if (active) return active
  const stop = terminate(child).then(() => confirmDrain(child)).finally(() => stopping.delete(child))
  stopping.set(child, stop)
  return stop
}

// taskkill can report success after an MSYS process changes parent. The
// shell's exit is then observable while its descendants still own the pipes.
function confirmDrain(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => afterBackgroundDrain(child, closed => {
    if (closed) resolve()
    else reject(new Error('Shell exited with output pipes still open. A descendant may still be running.'))
  }))
}

async function terminate(child: ChildProcess): Promise<void> {
  if (child.exitCode != null || child.signalCode != null) return
  if (!stopJob(child)) {
    const result = await endProcessTree(child, { groupSignal: 'SIGTERM' })
    if (!result.tree && result.via !== 'gone') {
      throw new Error(`Could not confirm termination of child processes: ${result.reason}`)
    }
  }
  if (child.exitCode != null || child.signalCode != null) return
  await new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      child.off('exit', done)
      reject(new Error('Shell exit not confirmed. Check BashOutput before retrying.'))
    }, TREE_KILL_DEADLINE_MS)
    child.once('exit', done)
  })
}
