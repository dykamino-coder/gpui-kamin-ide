// Owns bounded foreground shell output and process deadline settlement.
import { spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { errorResult, textResult } from '../tool-result'
import type { McpResult } from './shell-result'
import { windowsJobRunner } from './windows-job-runner'
import { StreamCapture } from './shell-output'
import { endProcessTree } from '../../../process-tree'

const TERMINATION_GRACE_MS = 1000
const EXIT_PIPE_IDLE_MS = 1500
/** A tree kill that never reports back still ends the root at this point. */
const TREE_KILL_CEILING_MS = 15_000
/**
 * The native shell tools drop leading blank lines and trailing whitespace of
 * the output and keep everything between, line endings included.
 */
export function normalizeOutput(text: string): string {
  return text.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()
}

export function runForegroundCommand(
  command: string,
  shell: string,
  timeout: number,
  shellFlags: string[] = ['-c'],
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
  onOutput?: (chunk: string) => void,
  cwd?: string,
  /** A shell started ahead of time (warm-shell.ts); it already carries the
   *  same runner, flags, environment and folder as the spawn below. */
  prestarted?: () => ChildProcess | null,
  /** The tool name in the empty-output notice, as the native tools word it. */
  label = 'Command',
): Promise<McpResult> {
  if (signal?.aborted)
    return Promise.resolve({
      ...errorResult('Command cancelled'),
      cancelled: true,
    })
  return new Promise((resolve) => {
    const stdoutCapture = new StreamCapture('stdout')
    const stderrCapture = new StreamCapture('stderr')
    let timedOut = false
    let cancelled = false
    let settled = false
    let drainTimer: ReturnType<typeof setTimeout> | undefined
    let forceTimer: ReturnType<typeof setTimeout> | undefined
    /** `taskkill /T` is still enumerating the tree from its live root. */
    let treeKilling = false

    const finish = async (code: number | null, failure?: string, pipesOpen = false): Promise<void> => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(drainTimer)
      drainTimer = undefined
      if (!timedOut && !cancelled) clearTimeout(forceTimer)
      signal?.removeEventListener('abort', abort)
      child.stdout?.destroy()
      child.stderr?.destroy()
      // finish() also closes a saved-output file, so it runs on every path.
      const [stdout, stderr] = await Promise.all([stdoutCapture.finish(), stderrCapture.finish()])
      if (failure) {
        resolve(errorResult(failure))
        return
      }
      const parts: string[] = []
      const output = normalizeOutput(stdout + stderr)
      if (code !== null && code !== 0) parts.push(`Exit code ${code}`)
      if (code === null && child.signalCode) parts.push(`Terminated by signal ${child.signalCode}`)
      if (output) parts.push(output)
      if (pipesOpen) parts.push('[Shell exited with output pipes still open. A descendant may still be running and later output may be missing.]')
      if (cancelled) parts.push('[Command cancelled; termination requested]')
      if (timedOut)
        parts.push(
          `[Command timed out after ${timeout}ms; termination requested. Check for surviving processes before retrying.]`,
        )
      const result: McpResult = textResult(parts.join('\n') || `(${label} completed with no output)`)
      result.exitCode = code
      if (stderr) result.stderr = normalizeOutput(stderr)
      if (cancelled) result.cancelled = true
      if (timedOut || cancelled || code !== 0) result.isError = true
      resolve(result)
    }

    // On Windows the command runs inside its own Job Object when the runner is
    // installed: ending the runner then ends every process of the command.
    const runner = windowsJobRunner()
    const argv = [...shellFlags, command]
    const child = prestarted?.() ?? spawn(runner ?? shell, runner ? [shell, ...argv] : argv, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
      // Match CLI: GIT_EDITOR=true blocks interactive git editor; CLAUDECODE=1
      // identifies our session so plugins/scripts can adapt. See CLI's
      // `utils/Shell.ts` — same two flags.
      env,
      cwd,
    })

    const signalTree = (signal: NodeJS.Signals): void => {
      if (process.platform !== 'win32' && child.pid) {
        try {
          process.kill(-child.pid, signal)
          return
        } catch {
          /* group already exited */
        }
      }
      try {
        child.kill(signal)
      } catch {
        /* close/exit race */
      }
    }
    const terminate = (): void => {
      if (forceTimer) return
      clearTimeout(drainTimer)
      drainTimer = undefined
      // Do not depend on close: descendants can keep inherited pipes open
      // after the shell exits, and .killed only means a signal was sent.
      forceTimer = setTimeout(() => {
        // The call settles here, but a tree kill still running keeps the root:
        // ending the root first orphans its descendants on Windows (Git Bash
        // children outlive it), and `taskkill /T` can then no longer find them.
        if (!treeKilling) signalTree('SIGKILL')
        finish(child.exitCode)
      }, TERMINATION_GRACE_MS)
      if (runner) {
        // The runner holds the only handle of the job. Its end closes the job,
        // Windows ends every process in it, the pipes close and `close`
        // settles the call; the timer above is only the ceiling.
        try {
          child.kill('SIGKILL')
        } catch {
          /* close/exit race */
        }
        return
      }
      if (process.platform === 'win32' && child.pid) {
        // The shared tree end lets the tree killer enumerate the live parent
        // before it ends anything (killing the shell first can orphan its
        // descendants), and ends the root itself when the tree killer fails or
        // outlives the ceiling (packages/host/process-tree.ts).
        treeKilling = true
        void endProcessTree(child, { deadlineMs: TREE_KILL_CEILING_MS }).finally(() => {
          treeKilling = false
        })
        return
      }
      signalTree('SIGTERM')
    }
    const abort = (): void => {
      if (timedOut) return
      clearTimeout(timer)
      cancelled = true
      terminate()
    }
    const timer = setTimeout(() => {
      timedOut = true
      terminate()
    }, timeout)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()

    // The live stream is decoded per stream across chunk boundaries; the
    // final result is decoded from the concatenated bytes below.
    let writes = 0
    const capture = (pipe: ChildProcess['stdout'], output: StreamCapture) => {
      const live = new StringDecoder('utf8')
      pipe?.on('data', (chunk: Buffer) => {
        if (settled) return
        if (onOutput) {
          const text = live.write(chunk)
          if (text) onOutput(text)
        }
        drainTimer?.refresh()
        const pending = output.push(chunk)
        if (!pending) return
        // Apply backpressure to this pipe only. Disk latency is not pipe idleness.
        writes++
        pipe.pause()
        void pending.then(() => {
          writes--
          drainTimer?.refresh()
          if (!settled) pipe.resume()
        })
      })
    }
    capture(child.stdout, stdoutCapture)
    capture(child.stderr, stderrCapture)

    child.on('error', (err) => finish(null, `Failed to execute command: ${err.message}`))
    // A descendant can inherit either pipe and keep 'close' pending long after
    // the shell has exited. Drain late writes, bounded by the original deadline.
    child.once('exit', code => {
      if (settled || forceTimer) return
      drainTimer = setTimeout(() => {
        if (writes) drainTimer?.refresh()
        else void finish(code, undefined, true)
      }, EXIT_PIPE_IDLE_MS)
    })
    child.on('close', (code) => finish(code))
  })
}
