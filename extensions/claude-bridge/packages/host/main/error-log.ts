// ============================================================================
// App-wide error log ring buffer (vendored from electron/main/error-log.ts).
// Captures console.error/warn plus feature-specific errors (marketplace git,
// MCP, etc.) so the Customize → Logs panel can surface them to the user.
//
// KAMIN DIFFERENCES vs the Electron original:
//  - NO process-level uncaughtException/unhandledRejection handlers: the
//    extension runs inside KaminIDE's shared ext-host child, which has its
//    own crash containment — adding listeners here would mask it.
//  - The console tee still installs (it only TEEs, never suppresses), but the
//    ext-host console is shared with other extensions, so entries are tagged
//    with an `exthost` source rather than pretending to be bridge-only.
// ============================================================================

import type { BrowserWindow } from '@kaminide/host-compat'
import { CircularBuffer } from '@kamin/bridge-contracts/circular-buffer'

import { LOG_CAPACITY, type LogEntry } from '@kamin/bridge-contracts/bridge-log'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'

const entries = new CircularBuffer<LogEntry>(LOG_CAPACITY)
let targetWindow: BrowserWindow | null = null
let sequence = 0

export function pushLog(level: LogEntry['level'], source: string, message: string, stack?: string): void {
  const entry: LogEntry = { seq: ++sequence, ts: Date.now(), level, source, message: truncate(message, 4000), stack: stack ? truncate(stack, 8000) : undefined }
  entries.add(entry)
  const win = targetWindow
  if (win && !win.isDestroyed()) {
    try { emitPageEvent(win.webContents, 'logs:entry', entry) } catch { /* webview may be reloading */ }
  }
}

export function getLogs(): LogEntry[] {
  return entries.toArray()
}

export function clearLogs(): void {
  entries.clear()
  const win = targetWindow
  if (win && !win.isDestroyed()) {
    try { emitPageEvent(win.webContents, 'logs:cleared', sequence) } catch { /* view closed */ }
  }
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  // V8 slices can keep the full original (including multi-MiB tool output).
  const prefix = Buffer.from(s.slice(0, max), 'utf16le').toString('utf16le')
  return prefix + `… (+${s.length - max} chars)`
}

// ── Console capture ─────────────────────────────────────────────────────────
// Tee console.error/warn into the ring buffer. Original behaviour (writing to
// the ext-host log) is preserved — we only TEE the output.

let capturing = false

function capture(level: 'error' | 'warn', args: unknown[]): void {
  if (capturing || !targetWindow) return
  capturing = true
  try {
    const { message, stack } = stringifyArgs(args)
    pushLog(level, 'exthost', message, level === 'error' ? stack : undefined)
  } catch { /* A diagnostic must never break its caller. */ }
  finally { capturing = false }
}

let releaseCurrent: (() => void) | undefined

export function installConsoleCapture(win: BrowserWindow): () => void {
  releaseCurrent?.()
  targetWindow = win
  const error = console.error
  const warn = console.warn
  const teeError = (...args: unknown[]) => { error.apply(console, args); if (releaseCurrent === dispose) capture('error', args) }
  const teeWarn = (...args: unknown[]) => { warn.apply(console, args); if (releaseCurrent === dispose) capture('warn', args) }
  console.error = teeError
  console.warn = teeWarn
  function dispose() {
    if (releaseCurrent !== dispose) return
    releaseCurrent = undefined
    targetWindow = null
    entries.clear()
    if (console.error === teeError) console.error = error
    if (console.warn === teeWarn) console.warn = warn
  }
  releaseCurrent = dispose
  return dispose
}

function stringifyArgs(args: unknown[]): { message: string; stack?: string } {
  const parts: string[] = []
  let stack: string | undefined
  for (const a of args) {
    if (a instanceof Error) {
      parts.push(a.message)
      if (!stack && a.stack) stack = a.stack
    } else if (typeof a === 'string') {
      parts.push(a)
    } else {
      try { parts.push(JSON.stringify(a)) } catch { parts.push(String(a)) }
    }
  }
  return { message: parts.join(' '), stack }
}
