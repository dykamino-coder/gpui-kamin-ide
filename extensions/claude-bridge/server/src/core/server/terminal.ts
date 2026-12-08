// ============================================================================
// Terminal WebSocket — browser-based PTYs of the registered engines' console commands
// ============================================================================

import { WebSocketServer, WebSocket as WS } from 'ws'
import type { Server as HttpServer } from 'http'
import os from 'os'
import { registerWsRoute } from './ws'
import { eventBus } from '../events/bus'
import { terminalEnv } from './terminal-env'
import { launchEngineCommand } from '../engine/admin-commands'
import type { EngineTerminalLaunch } from '../engine/admin-driver'
import { warnLog } from '../logging'
import { typeWhenReady } from './terminal-type-when-ready'
import { OutputFlow } from './terminal-output-flow'

const sessions = new Set<{ pty: ReturnType<typeof import('node-pty').spawn>; ws: WS }>()

/** Console processes told to stop that have not exited yet. They are still
 *  processes of this server: counted, and ended at shutdown. */
const stopping = new Set<ReturnType<typeof import('node-pty').spawn>>()
/** How long a console process gets to exit after its browser left, before it
 *  is killed outright; and how long after that until it is reported as stuck. */
export const TERMINAL_STOP_GRACE_MS = 5000

function broadcastSessionCount(): void {
  eventBus.emit('terminal:sessions', { count: getTerminalSessionCount() })
}

/**
 * Attach a WebSocket server on `/ws/terminal` for interactive PTY sessions.
 * Codex sessions exclusively lease the shared account home until process exit.
 */
export function attachTerminalWebSocket(_server: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true })

  // Register route with central upgrade handler
  registerWsRoute('/ws/terminal', wss)

  wss.on('connection', async (ws: WS, request) => {
    let pty: ReturnType<typeof import('node-pty').spawn>
    let pendingType: EngineTerminalLaunch['typeWhenReady']
    let release: (() => Promise<void>) | undefined
    let disconnected = false
    ws.once('close', () => {
      disconnected = true
    })
    try {
      // Every terminal is a registered engine's declared command: a connection
      // without one is refused like an unknown pair, never a bare server shell.
      const params = new URL(request.url ?? '/', 'http://localhost').searchParams
      const launch = await launchEngineCommand(params.get('engine') ?? '', params.get('command') ?? '')
      release = launch.release
      pendingType = launch.typeWhenReady
      if (disconnected) {
        await release?.()
        return
      }
      // Resolve the registry pair before loading the native PTY module.
      const nodePty = await import('node-pty')
      if (disconnected) {
        await release?.()
        return
      }
      pty = nodePty.spawn(launch.file, launch.args, {
        name: 'xterm-256color',
        cols: 80,
        rows: 24,
        cwd: os.homedir(),
        env: launch.env ?? terminalEnv(),
      })
    } catch (err) {
      await release?.()
      const msg = err instanceof Error ? err.message : String(err)
      ws.send(JSON.stringify({ type: 'error', data: `Failed to spawn PTY: ${msg}` }))
      ws.close()
      return
    }

    const session = { pty, ws }
    sessions.add(session)
    broadcastSessionCount()

    // PTY → Browser (trailing-edge debounce + max wait)
    // Waits for a gap in output before sending, so full TUI redraws arrive as one chunk.
    // Max wait prevents starvation on continuous output.
    let outputBuffer = ''
    let trailTimer: ReturnType<typeof setTimeout> | null = null
    let maxTimer: ReturnType<typeof setTimeout> | null = null
    let exited = false
    let stopRequested = false
    // The CLI waits while the page has not taken what was already sent.
    const flow = new OutputFlow({
      buffered: () => ws.bufferedAmount,
      pause: () => pty.pause(),
      resume: () => {
        if (!exited && !disconnected) pty.resume()
      },
    })
    function clearOutputTimers() {
      if (trailTimer) {
        clearTimeout(trailTimer)
        trailTimer = null
      }
      if (maxTimer) {
        clearTimeout(maxTimer)
        maxTimer = null
      }
    }
    function flushOutput() {
      clearOutputTimers()
      const data = outputBuffer
      outputBuffer = ''
      if (data && !disconnected && ws.readyState === WS.OPEN) {
        ws.send(JSON.stringify({ type: 'output', data }))
        flow.noteSent(data.length)
      }
    }
    // A launch may name a TUI command to type once the CLI shows its input prompt.
    const autoType =
      pendingType &&
      typeWhenReady({
        ...pendingType,
        write: (data) => {
          if (exited || disconnected) throw new Error('Console closed')
          pty.write(data)
        },
        // Outside the TUI's screen: its next redraw would overwrite text in the stream.
        hint: (message) => {
          if (!exited && !disconnected && ws.readyState === WS.OPEN)
            ws.send(JSON.stringify({ type: 'notice', data: message }))
        },
      })
    pty.onData((data: string) => {
      if (exited || disconnected) return
      autoType?.output(data)
      outputBuffer += data
      // Reset trailing timer on each chunk — wait for gap in output
      if (trailTimer) clearTimeout(trailTimer)
      trailTimer = setTimeout(flushOutput, 8)
      // Max wait: don't hold data longer than 32ms
      if (!maxTimer) {
        maxTimer = setTimeout(flushOutput, 32)
      }
    })

    // The browser left: the process is asked to stop, stays accounted until it
    // really exits, is killed outright after the grace and reported if even
    // that does not end it.
    let stopTimer: ReturnType<typeof setTimeout> | null = null
    function stopProcess() {
      stopping.add(pty)
      try {
        pty.kill()
      } catch {
        /* already gone: onExit follows */
      }
      stopTimer = setTimeout(() => {
        warnLog('Terminal process ignored the stop request; killing it', { pid: pty.pid })
        try {
          // Windows has no signals: a second kill is the forced one there.
          if (process.platform === 'win32') pty.kill()
          else pty.kill('SIGKILL')
        } catch {
          /* already gone */
        }
        stopTimer = setTimeout(() => {
          stopTimer = null
          warnLog('Terminal process is still alive after a forced kill', { pid: pty.pid })
        }, TERMINAL_STOP_GRACE_MS)
        stopTimer.unref?.()
      }, TERMINAL_STOP_GRACE_MS)
      stopTimer.unref?.()
    }

    // PTY exit
    pty.onExit(({ exitCode }: { exitCode: number }) => {
      if (exited) return
      exited = true
      flow.dispose()
      if (stopTimer) clearTimeout(stopTimer)
      stopTimer = null
      stopping.delete(pty)
      cancelRedraw()
      autoType?.dispose()
      // kill() is asynchronous: keep the lease until the CLI actually exits.
      void release?.().catch((error) => warnLog('Terminal account refresh failed', { reason: String(error) }))
      // Flush and cancel both debounce timers before the final frame closes the socket.
      flushOutput()
      if (!disconnected && ws.readyState === WS.OPEN) {
        ws.send(JSON.stringify({ type: 'exit', code: exitCode }))
        ws.close()
      }
      sessions.delete(session)
      broadcastSessionCount()
    })

    // A TUI repaints on a window-size signal, and the kernel sends one only
    // when the size really changes: the same size again signals nothing. A
    // redraw is one column less and, a moment later, the size back.
    let size = { cols: 80, rows: 24 }
    let redrawTimer: ReturnType<typeof setTimeout> | null = null
    function cancelRedraw() {
      if (redrawTimer) clearTimeout(redrawTimer)
      redrawTimer = null
    }
    function redraw() {
      if (redrawTimer || exited || disconnected || size.cols <= 2) return
      const { cols, rows } = size
      pty.resize(cols - 1, rows)
      redrawTimer = setTimeout(() => {
        redrawTimer = null
        try {
          pty.resize(cols, rows)
        } catch {
          /* exited */
        }
      }, 150)
    }

    // Browser → PTY
    ws.on('message', (raw: Buffer | string) => {
      try {
        const msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString())
        if (msg.type === 'input' && typeof msg.data === 'string') {
          // The client marks keyboard and paste input; xterm's automatic replies
          // to the CLI's queries (device attributes, colours, focus, mouse) are not.
          if (msg.user === true) autoType?.userInput()
          pty.write(msg.data)
        } else if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
          // The browser's size is the size: a redraw in flight must not put the old one back.
          cancelRedraw()
          size = { cols: Math.max(1, msg.cols), rows: Math.max(1, msg.rows) }
          pty.resize(size.cols, size.rows)
        } else if (msg.type === 'refresh') {
          redraw()
        } else if (msg.type === 'drawn') {
          flow.noteTaken(msg.total)
        }
      } catch {
        // Ignore malformed messages
      }
    })

    function cleanup() {
      disconnected = true
      flow.dispose()
      cancelRedraw()
      autoType?.dispose()
      clearOutputTimers()
      outputBuffer = ''
      if (!exited && !stopRequested) {
        stopRequested = true
        stopProcess()
      }
      sessions.delete(session)
      broadcastSessionCount()
    }

    // Browser disconnect → kill PTY
    ws.on('close', cleanup)
    ws.on('error', cleanup)
  })
}

/** Console processes of this server: open consoles and those still exiting. */
export function getTerminalSessionCount(): number {
  return sessions.size + stopping.size
}

/** Clean up all active PTY sessions (called on server shutdown). */
export function cleanupTerminal(): void {
  for (const session of sessions) {
    try {
      session.pty.kill()
    } catch {}
    try {
      session.ws.close()
    } catch {}
  }
  sessions.clear()
  // The server is going: what was still exiting gets no more grace.
  for (const pty of stopping) {
    try {
      if (process.platform === 'win32') pty.kill()
      else pty.kill('SIGKILL')
    } catch {}
  }
  stopping.clear()
}
