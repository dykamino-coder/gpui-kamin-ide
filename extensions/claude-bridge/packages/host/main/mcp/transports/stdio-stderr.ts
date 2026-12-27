import type { ChildProcess } from 'node:child_process'
import { stopPeer } from '../../lib/stop-peer'
import type { TransportContext, McpServerState } from './context'

/** MCP peers use stderr for ordinary logging as well as transport failures. */
function stderrFailure(line: string): boolean {
  if (/^\s*\[?(?:trace|debug|info)\b/i.test(line)) return false
  return /\b(?:error|fatal|panic|exception|failed|refused|ENOENT|ECONNREFUSED|EPIPE|MODULE_NOT_FOUND)\b|cannot find module/i.test(line)
}

function missingProfile(line: string): boolean {
  return /конфигурация не найдена|configuration (?:file )?not found/i.test(line)
    || /(?:^|\s)(?:стенд|профиль)\s+.{1,120}?\s+не настроен(?:[.!,;:\s]|$)/i.test(line)
}

export function watchStderr(
  ctx: TransportContext, id: string, state: McpServerState, proc: ChildProcess,
  finish: (ok: boolean, error?: Error) => void,
): () => boolean {
  let stderrBuf = ''
  let missingConfig = false
  // Circuit breaker: some MCP servers (e.g. unity-mcp) hammer their own
  // internal reconnect loop and dump identical errors several times per
  // second when the upstream (named pipe / socket / external app) is
  // offline. Kill the child after either:
  //   (a) a sustained burst — N stderr errors in W seconds, or
  //   (b) the SAME error line repeated R times in a row.
  const STDERR_BURST_LIMIT = 20     // lines
  const STDERR_BURST_WINDOW = 10000 // 10s
  const STDERR_REPEAT_LIMIT = 8     // identical-line streak
  let stderrTimes: number[] = []
  let lastLine = ''
  let lastLineCount = 0
  let circuitTripped = false
  // How many stderr lines go to the process console (the log panel gets them all)
  const STDERR_CONSOLE_LIMIT = 5
  let stderrConsoleCount = 0
  const tripCircuit = (reason: string) => {
    if (circuitTripped) return
    circuitTripped = true
    const msg = `[stdio] circuit breaker tripped — ${reason}; killing child to stop the spam loop`
    console.error(`[MCP ${state.config.name}]`, msg)
    ctx.appendLog(id, 'error', msg)
    state.status = 'error'
    state.error = 'Circuit breaker: too many stderr errors'
    stopPeer(proc)
    ctx.notifyChanged()
    // Settle a pending connect Promise so the manager doesn't sit on the
    // connection timeout — reject immediately as a connect failure.
    finish(false, new Error('Circuit breaker: too many stderr errors'))
  }
  proc.stderr?.on('data', (data: string) => {
    if (circuitTripped || state.process !== proc) return
    const text = data
    stderrBuf += text
    let idx: number
    while ((idx = stderrBuf.indexOf('\n')) !== -1) {
      const line = stderrBuf.slice(0, idx).replace(/\r$/, '')
      stderrBuf = stderrBuf.slice(idx + 1)
      if (!line) continue
      const failure = stderrFailure(line)
      if (failure) {
        const now = Date.now()
        stderrTimes = stderrTimes.filter(t => now - t < STDERR_BURST_WINDOW)
        stderrTimes.push(now)
        if (line === lastLine) lastLineCount++
        else { lastLine = line; lastLineCount = 1 }
        if (stderrTimes.length > STDERR_BURST_LIMIT) {
          tripCircuit(`${stderrTimes.length} stderr errors in ${STDERR_BURST_WINDOW / 1000}s`)
          return
        }
        if (lastLineCount > STDERR_REPEAT_LIMIT) {
          tripCircuit(`identical line repeated ${lastLineCount}× ("${line.slice(0, 80)}")`)
          return
        }
      } else {
        lastLineCount = 0
      }
      // Only the first lines go to the CONSOLE: each one travels child →
      // parent → stdout → client, and a broken server (unity-mcp: 168 lines
      // in one run) blocked that path on a cold start. The log panel gets
      // EVERYTHING. A missing server file (the plugin was removed, its entry
      // stayed) is not cured by retries: the exit handler sees the reason and
      // does not reconnect.
      if (!state.permanentFailure && (line.includes('Cannot find module') || line.includes('MODULE_NOT_FOUND'))) {
        state.permanentFailure = line.trim()
      }
      stderrConsoleCount += 1
      if (stderrConsoleCount <= STDERR_CONSOLE_LIMIT) {
        const log = failure ? console.error : console.info
        log(`[MCP ${state.config.name}] stderr:`, line)
      } else if (stderrConsoleCount === STDERR_CONSOLE_LIMIT + 1) {
        console.info(`[MCP ${state.config.name}] stderr: …the rest is only in the log panel`)
      }
      ctx.appendLog(id, 'stderr', line)
      // A launcher can print instructions after its actual error. Keep the
      // diagnosis without forwarding local paths or token setup links.
      if (missingProfile(line)) missingConfig = true
      if (state.start) state.start.lastStderr = missingConfig
        ? 'Missing configuration. Set up this connector profile before retrying.'
        : line.trim()
    }
  })

  return () => circuitTripped
}
