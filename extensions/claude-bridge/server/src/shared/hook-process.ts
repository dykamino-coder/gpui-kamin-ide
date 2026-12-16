import type { ChildProcess } from 'node:child_process'
import { endProcessTree } from './process-tree'
import { registeredTimers } from '../../../packages/runtime/registered-timers.js'

const { clearTimeout, setTimeout } = registeredTimers('shared.hook-process')

export interface HookProcessResult {
  stdout: string
  stderr: string
  exitCode: number
  outcome: 'success' | 'error' | 'timeout' | 'cancelled'
  /** Complete JSON decisions are accepted only after a successful exit. */
  jsonOutput?: Record<string, unknown>
  durationMs: number
}

/** Characters kept per hook stream; a runaway hook must not grow them unbounded. */
export const HOOK_OUTPUT_CAP = 1024 * 1024
/** How long an exited hook's result waits for its output pipes to end. */
export const HOOK_OUTPUT_DRAIN_MS = 1000

/** Keeps the first HOOK_OUTPUT_CAP characters and counts what it dropped. */
function boundedText(): { text: string; dropped: number; add(chunk: string): void } {
  const state = {
    text: '',
    dropped: 0,
    add(chunk: string): void {
      const room = HOOK_OUTPUT_CAP - state.text.length
      if (room > 0) state.text += chunk.slice(0, room)
      state.dropped += Math.max(0, chunk.length - Math.max(0, room))
    },
  }
  return state
}

/** The caller starts the hook in its own process group on POSIX. */
export function collectHookResult(
  proc: ChildProcess,
  payload: object,
  start: number,
  timeoutMs: number,
): Promise<HookProcessResult> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: HookProcessResult): void => {
      if (settled) return
      settled = true
      // Descendants may still write. Keep draining without retaining their output.
      proc.stdout?.off('data', stdoutCap.add)
      proc.stderr?.off('data', stderrCap.add)
      stdoutCap.text = stderrCap.text = ''
      resolve(result)
    }
    const stdoutCap = boundedText()
    const stderrCap = boundedText()
    // setEncoding decodes across chunk boundaries; per-chunk toString split
    // multi-byte characters into U+FFFD.
    proc.stdout?.setEncoding('utf8')
    proc.stderr?.setEncoding('utf8')
    proc.stdout?.on('data', stdoutCap.add)
    proc.stderr?.on('data', stderrCap.add)
    const streams = (): { stdout: string; stderr: string } => ({
      stdout: stdoutCap.text,
      // A cut stdout is reported, never passed on as the hook's whole output.
      stderr:
        stderrCap.text +
        (stdoutCap.dropped
          ? `\n[hook stdout exceeded ${HOOK_OUTPUT_CAP} characters; ${stdoutCap.dropped} were dropped]`
          : '') +
        (stderrCap.dropped
          ? `\n[hook stderr exceeded ${HOOK_OUTPUT_CAP} characters; ${stderrCap.dropped} were dropped]`
          : ''),
    })

    const killer = setTimeout(() => {
      void endProcessTree(proc)
      const { stdout, stderr } = streams()
      finish({
        stdout,
        stderr: stderr + `\n[hook killed after ${timeoutMs}ms]`,
        exitCode: 124,
        outcome: 'timeout',
        durationMs: Date.now() - start,
      })
    }, timeoutMs)

    // `exit` can arrive before the last output: only `close` means the pipes
    // have ended (BR-18B). A background child of the hook may keep them open,
    // so after `exit` the result waits for `close` only for a short window.
    let drain: ReturnType<typeof setTimeout> | undefined
    const report = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return
      clearTimeout(killer)
      clearTimeout(drain)
      const { stdout, stderr } = streams()
      let jsonOutput: Record<string, unknown> | undefined
      if (code === 0 && !stdoutCap.dropped) {
        try {
          const trimmed = stdout.trim()
          if (trimmed.startsWith('{')) jsonOutput = JSON.parse(trimmed)
        } catch {
          /* not JSON, keep raw stdout */
        }
      }
      finish({
        stdout,
        stderr: signal ? stderr + `\n[hook terminated by ${signal}]` : stderr,
        exitCode: code ?? 1,
        outcome: code === 0 ? 'success' : 'error',
        jsonOutput,
        durationMs: Date.now() - start,
      })
    }
    let exitCode: number | null = null
    proc.once('exit', (code, signal) => {
      if (settled) return
      clearTimeout(killer)
      exitCode = code
      drain = setTimeout(() => report(code, signal), HOOK_OUTPUT_DRAIN_MS)
    })
    proc.once('close', (code, signal) => report(code ?? exitCode, signal))

    proc.once('error', (err) => {
      if (settled) return
      clearTimeout(killer)
      clearTimeout(drain)
      const { stdout, stderr } = streams()
      finish({
        stdout,
        stderr: stderr + `\nspawn error: ${err.message}`,
        exitCode: 127,
        outcome: 'error',
        durationMs: Date.now() - start,
      })
    })

    proc.stdin?.on('error', () => {
      /* ignore EPIPE when the hook exits without reading stdin */
    })
    try {
      proc.stdin?.write(JSON.stringify(payload))
      proc.stdin?.end()
    } catch {
      /* ignore EPIPE */
    }
  })
}
