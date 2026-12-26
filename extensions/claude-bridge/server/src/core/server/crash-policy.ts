// What the server does with an error nothing caught. A stray throw has already
// unwound its own request or timer; every other chat and the listeners still
// work, so the process logs it and goes on. It exits, for a clean restart by the
// supervisor, only out of memory or when such errors come in a loop.
import { errorLog } from '../logging'

/** Connections that broke. The same reset comes with many texts, so the code is asked first. */
const BENIGN_CODES = new Set([
  'ECONNRESET',
  'EPIPE',
  'ECONNREFUSED',
  'ENOTFOUND',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'ECONNABORTED',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ERR_STREAM_DESTROYED',
  'ABORT_ERR',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_ABORTED',
  'UND_ERR_CLOSED',
  'UND_ERR_DESTROYED',
])

const BENIGN_TEXTS = [
  // node-pty on Windows, when a child exits.
  'write EOF',
  'write EPIPE',
  'AttachConsole failed',
  'read ECONNRESET',
  // undici, when a streamed answer or a tunnel closes half-way.
  'terminated',
  'ERR_STREAM_PREMATURE_CLOSE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'Headers Timeout Error',
  'Body Timeout Error',
  'Headers Overflow Error',
  'other side closed',
  'Secure Proxy Connection failed',
  // A last chunk for a stream whose reader has gone (the tab was closed).
  'ReadableStream is already closed',
]

const WINDOW_MS = 10_000
const LOOP_MAX = 20

export type Verdict = 'broken-connection' | 'out-of-memory' | 'crash-loop' | 'survive'

const codeOf = (error: Error): string | undefined => {
  const { code, cause } = error as { code?: string; cause?: { code?: string } }
  return code ?? cause?.code
}

/** Judges each uncaught error; `now` is the clock the loop is measured by. */
export function crashJudge(now: () => number = Date.now): (error: Error) => Verdict {
  const recent: number[] = []
  return (error) => {
    const code = codeOf(error)
    const text = String(error.message ?? '')
    if ((code && BENIGN_CODES.has(code)) || error.name === 'AbortError' || BENIGN_TEXTS.some((t) => text.includes(t)))
      return 'broken-connection'
    // V8 mostly aborts by itself before this; a stack overflow is a RangeError too, but its frames are gone.
    if (error instanceof RangeError && /out of memory/i.test(text)) return 'out-of-memory'
    recent.push(now())
    while (recent[0]! < now() - WINDOW_MS) recent.shift()
    return recent.length > LOOP_MAX ? 'crash-loop' : 'survive'
  }
}

export function installCrashPolicy(shutdown: () => Promise<void>): void {
  const judge = crashJudge()
  process.on('uncaughtException', (error) => {
    errorLog('Uncaught exception', { message: error.message, stack: error.stack })
    const code = codeOf(error)
    const said = `${error.message}${code ? ` [${code}]` : ''}`
    switch (judge(error)) {
      case 'broken-connection':
        console.error(`[bridge] Non-fatal exception (ignored): ${said}`)
        return
      case 'survive':
        console.error(`[bridge] Uncaught exception SURVIVED (logged, continuing): ${said}`)
        return
      case 'out-of-memory':
        console.error(`[bridge] Fatal: out of memory — exiting for restart: ${said}`)
        break
      case 'crash-loop':
        console.error(
          `[bridge] Crash-loop: over ${LOOP_MAX} uncaught exceptions in ${WINDOW_MS}ms — exiting for restart`,
        )
    }
    void shutdown()
  })
  process.on('unhandledRejection', (reason) => {
    errorLog('Unhandled rejection', {
      reason: reason instanceof Error ? { message: reason.message, stack: reason.stack } : String(reason),
    })
    console.error(`[bridge] Unhandled rejection: ${reason}`)
  })
}
