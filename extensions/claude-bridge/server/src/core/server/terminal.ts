import { WebSocketServer, WebSocket as WS } from 'ws'
import type { Server as HttpServer } from 'http'
import os from 'os'
import { registerWsRoute } from './ws'
import { TerminalSessions } from './terminal-sessions'
import { terminalEnv } from './terminal-env'
import { launchEngineCommand } from '../engine/admin-commands'
import type { EngineTerminalLaunch } from '../engine/admin-driver'
import { warnLog } from '../logging'
import { typeWhenReady } from './terminal-type-when-ready'
import { OutputFlow } from './terminal-output-flow'
import { terminalStop } from './terminal-stop'
import { awaitPtyEnd, loadNodePty, ownPty } from '../pty/pty-lifetime'
import { registeredTimers } from '../utils/registered-timers'
import { onSocketWritable, socketWriteCompleted } from '../utils/socket-writes'
import { readTerminalClientFrame, sendTerminalFrame } from '@kamin/bridge-contracts/dashboard-wire'
import { agreeWire } from '@kamin/bridge-contracts/wire-versions'

const { clearTimeout, setTimeout } = registeredTimers('core.server.terminal')
export { TERMINAL_STOP_GRACE_MS } from './terminal-stop'
const sessions = new TerminalSessions()
/**
 * Attach a WebSocket server on `/ws/terminal` for interactive PTY sessions.
 * Codex sessions exclusively lease the shared account home until process exit.
 */
export function attachTerminalWebSocket(_server: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true })

  registerWsRoute('/ws/terminal', wss)
  const generation = sessions.generation

  wss.on('connection', async (ws: WS, request) => {
    if (generation !== sessions.generation) return ws.close()
    let pty: ReturnType<typeof import('node-pty').spawn>
    let pendingType: EngineTerminalLaunch['typeWhenReady']
    let release: (() => Promise<void>) | undefined
    let disconnected = false
    // The console's wire, read from its first frame.
    let wireAgreed = false
    let wireRefused = false
    const cancelled = () => disconnected || generation !== sessions.generation
    let onDisconnect: (() => void) | undefined
    function disconnectedOnce() {
      if (disconnected) return
      disconnected = true
      onDisconnect?.()
    }
    ws.once('close', disconnectedOnce)
    ws.on('error', disconnectedOnce)
    function releaseAccount() {
      return release?.().catch((error) => warnLog('Terminal account refresh failed', { reason: String(error) }))
    }
    function abandonLaunch() {
      const released = releaseAccount()
      if (!disconnected) ws.close()
      return released
    }
    try {
      // Every terminal is a registered engine's declared command: a connection
      // without one is refused like an unknown pair, never a bare server shell.
      const params = new URL(request.url ?? '/', 'http://localhost').searchParams
      const launch = await launchEngineCommand(params.get('engine') ?? '', params.get('command') ?? '')
      release = launch.release
      pendingType = launch.typeWhenReady
      if (cancelled()) return abandonLaunch()
      // Resolve the registry pair before loading the native PTY module.
      const nodePty = await loadNodePty()
      if (cancelled()) return abandonLaunch()
      const env = launch.env ?? terminalEnv()
      const options = { name: 'xterm-256color', cols: 80, rows: 24, cwd: os.homedir(), env }
      pty = ownPty(nodePty.spawn(launch.file, launch.args, options))
    } catch (err) {
      if (cancelled()) return abandonLaunch()
      await releaseAccount()
      if (cancelled()) return
      const msg = err instanceof Error ? err.message : String(err)
      sendTerminalFrame(ws, { type: 'error', data: `Failed to spawn PTY: ${msg}` })
      ws.close()
      return
    }

    const stop = terminalStop(pty)

    // PTY → Browser (trailing-edge debounce + max wait)
    // Waits for a gap in output before sending, so full TUI redraws arrive as one chunk.
    // Max wait prevents starvation on continuous output.
    let outputBuffer = ''
    let trailTimer: ReturnType<typeof setTimeout> | null = null
    let maxTimer: ReturnType<typeof setTimeout> | null = null
    let exited = false
    // The CLI waits while the page has not taken what was already sent.
    const flow = new OutputFlow({
      buffered: () => ws.bufferedAmount,
      onWritable: (listener) => onSocketWritable(ws, listener),
      pause: () => pty.pause(),
      resume: () => {
        if (!exited && !disconnected) pty.resume()
      },
    })
    function clearOutputTimers() {
      if (trailTimer) clearTimeout(trailTimer)
      if (maxTimer) clearTimeout(maxTimer)
      trailTimer = maxTimer = null
    }
    function flushOutput() {
      clearOutputTimers()
      const data = outputBuffer
      outputBuffer = ''
      if (data && !disconnected && ws.readyState === WS.OPEN) {
        sendTerminalFrame(ws, { type: 'output', data }, socketWriteCompleted(ws))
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
            sendTerminalFrame(ws, { type: 'notice', data: message })
        },
      })
    pty.onData((data: string) => {
      if (exited || disconnected) return
      autoType?.output(data)
      outputBuffer += data
      // Reuse both handles throughout a burst, keeping the 32 ms cap fixed.
      if (trailTimer) trailTimer.refresh()
      else trailTimer = setTimeout(flushOutput, 8)
      maxTimer ??= setTimeout(flushOutput, 32)
    })

    pty.onExit(({ exitCode }: { exitCode: number }) => {
      if (exited) return
      exited = true
      flow.dispose()
      stop.finish()
      cancelRedraw()
      autoType?.dispose()
      // kill() is asynchronous: keep the lease until the CLI actually exits.
      void releaseAccount()
      if (sessions.delete(shutdown)) sessions.broadcast()
      // Flush the pending tail before the final exit frame.
      flushOutput()
      if (!disconnected && ws.readyState === WS.OPEN) {
        sendTerminalFrame(ws, { type: 'exit', code: exitCode })
        ws.close()
      }
    })

    // A TUI only repaints on a real size change. Shrink briefly and restore.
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

    ws.on('message', (raw: Buffer | string) => {
      if (disconnected || exited || wireRefused) return
      try {
        const msg = readTerminalClientFrame(typeof raw === 'string' ? raw : raw.toString())
        if (msg && !wireAgreed) {
          // The console's first frame names its wire; only a console that named
          // one gets the answer (an older console would not read it).
          wireAgreed = true
          const offered = (msg as { wire?: unknown }).wire
          const wire = agreeWire('console', offered)
          if (!wire.ok) {
            wireRefused = true
            sendTerminalFrame(ws, { type: 'error', data: wire.refusal.message, refusal: wire.refusal })
            ws.close(4002, 'Console wire refused')
            return
          }
          if (offered !== undefined) sendTerminalFrame(ws, { type: 'wire', wire: wire.version })
        }
        if (msg?.type === 'input') {
          // The client marks keyboard and paste input; xterm's automatic replies
          // to the CLI's queries (device attributes, colours, focus, mouse) are not.
          if (msg.user === true) autoType?.userInput()
          pty.write(msg.data)
        } else if (msg?.type === 'resize') {
          // The browser's size is the size: a redraw in flight must not put the old one back.
          cancelRedraw()
          size = { cols: Math.max(1, msg.cols), rows: Math.max(1, msg.rows) }
          pty.resize(size.cols, size.rows)
        } else if (msg?.type === 'refresh') {
          redraw()
        } else if (msg?.type === 'drawn') {
          flow.noteTaken(msg.total)
        }
      } catch {
        // Ignore malformed messages
      }
    })

    function detach() {
      disconnected = true
      const paused = flow.isPaused
      flow.dispose()
      cancelRedraw()
      autoType?.dispose()
      clearOutputTimers()
      outputBuffer = ''
      // A paused read side can withhold the final close event. Drain the
      // discarded tail without ever writing it to the disconnected client.
      if (paused && !exited) {
        try {
          pty.resume()
        } catch {
          /* already gone */
        }
      }
    }

    onDisconnect = () => {
      detach()
      stop.disconnect()
    }

    function shutdown() {
      detach()
      stop.shutdown()
      try {
        ws.close()
      } catch {
        /* socket already closed */
      }
      return awaitPtyEnd(pty, 'admin terminal')
    }

    sessions.add(shutdown)
    sessions.broadcast()
  })
}

export function getTerminalSessionCount(): number {
  return sessions.size
}

/** Stop every terminal; resolves once their PTYs' owners have ended (bounded). */
export async function cleanupTerminal(): Promise<void> {
  await sessions.shutdown()
}
