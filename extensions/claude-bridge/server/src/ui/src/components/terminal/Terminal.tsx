import { useEffect, useRef, useState } from 'preact/hooks'
import '@xterm/xterm/css/xterm.css'
import * as tc from '@kamin/bridge-ui/terminal-console/index'
import '@kamin/bridge-ui/terminal-console/console.css'
import styles from './Terminal.module.css'
import { api } from '../../services/api-client'
import { readTerminalServerFrame, sendTerminalFrame } from '@kamin/bridge-contracts/dashboard-wire'
import { WIRE, readWireAnswer } from '@kamin/bridge-contracts/wire-versions'
import { codexAccountEventAt } from '../../signals/server'
import { EngineCard, EngineIcon } from '../dashboard/EngineCards'
import {
  dashboardEngines,
  refreshEngineSnapshots,
  emptyEngineInventoryMessage,
  requestedTerminalCommand,
} from '../../signals/engines'
import {
  quickCommands,
  terminalEngines,
  terminalTitleBanner,
  engineAccountAction,
  type TerminalEngine,
  type QuickCommand,
} from './quick-commands'

/** Characters drawn between two reports to the server; well under the level
 *  at which the server lets a paused CLI run again. */
const DRAWN_REPORT_STEP = 32 * 1024

export function Terminal() {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<import('@xterm/xterm').Terminal | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const retireRef = useRef<(() => void) | null>(null)
  const generationRef = useRef(0)
  const fitRef = useRef<import('@xterm/addon-fit').FitAddon | null>(null)
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'disconnected' | 'error'>('idle')
  const [errorMsg, setErrorMsg] = useState('')
  const [hasOutput, setHasOutput] = useState(false)
  const [terminalReady, setTerminalReady] = useState(false)
  const launchRef = useRef<{
    command: string
    engine: TerminalEngine
    notice: string | null
    executed: boolean
    active?: boolean
  } | null>(null)
  const engines = terminalEngines(dashboardEngines.value)
  const [engine, setEngine] = useState<TerminalEngine | null>(null)
  const selected = engines.find((entry) => entry.id === engine) ?? engines[0]
  const titleBanner = terminalTitleBanner(selected?.console.title ?? '')
  const engineRef = useRef<TerminalEngine | null>(selected?.id ?? null)
  const [showAccount, setShowAccount] = useState(false)
  const [accountBusy, setAccountBusy] = useState(false)
  const [accountError, setAccountError] = useState('')
  const [usageHint, setUsageHint] = useState<string | null>(null)

  useEffect(() => {
    const refresh = () => refreshEngineSnapshots().catch(() => {})
    void refresh()
    const timer = setInterval(() => void refresh(), 30_000)
    return () => {
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (engineRef.current === (selected?.id ?? null)) return
    selectEngine(selected?.id ?? null)
  }, [selected?.id])

  const requestedCommand = requestedTerminalCommand.value
  useEffect(() => {
    if (!requestedCommand) return
    const entry = terminalEngines(dashboardEngines.value).find((item) => item.id === requestedCommand.engine)
    if (!entry) return
    requestedTerminalCommand.value = null
    selectEngine(entry.id)
    sendCommand(requestedCommand.command)
  }, [terminalReady, requestedCommand, dashboardEngines.value])

  function retireConnection() {
    retireRef.current?.()
    retireRef.current = null
    const ws = wsRef.current
    wsRef.current = null
    ws?.close()
  }

  function resetConsole(after?: () => void) {
    retireConnection()
    setStatus('idle')
    const generation = ++generationRef.current
    const term = termRef.current
    if (!term) return
    // reset() does not clear xterm's asynchronous parser queue. Drain old
    // writes before resetting and before allowing the next socket to produce.
    term.write('', () => {
      if (generationRef.current !== generation || termRef.current !== term) return
      term.reset()
      after?.()
    })
  }

  // All launch sources only replace the desired launch. Readiness and requests
  // meet here, so an early request is retained until xterm can execute it.
  function executeDesiredLaunch() {
    const launch = launchRef.current
    if (!termRef.current || !launch || launch.executed) return
    launch.executed = true
    setUsageHint(launch.notice)
    setHasOutput(false)
    resetConsole(() => connect(launch))
    launch.active = true
  }

  function connect(launch: NonNullable<typeof launchRef.current>) {
    const term = termRef.current
    if (!term) return

    setStatus('connecting')
    setErrorMsg('')

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const suffix = `?engine=${encodeURIComponent(launch.engine)}&command=${encodeURIComponent(launch.command)}`
    const ws = new WebSocket(`${proto}//${location.host}/ws/terminal${suffix}`)
    wsRef.current = ws
    let active = true
    const current = () => active && wsRef.current === ws && termRef.current === term

    ws.onopen = () => {
      if (!current()) return
      setStatus('connected')
      if (termRef.current && fitRef.current) {
        fitRef.current.fit()
        // The first frame names the console's wire; the server answers with the agreed one.
        sendTerminalFrame(ws, {
          type: 'resize',
          cols: termRef.current.cols,
          rows: termRef.current.rows,
          wire: WIRE.console,
        })
      }
    }

    // A page shown again asks the CLI for one redraw: a hidden page's xterm
    // may have skipped frames. An idle visible console asks for nothing.
    const page = typeof document === 'undefined' ? null : document
    const redrawWhenShown = () => {
      if (page?.visibilityState === 'visible' && current() && ws.readyState === WebSocket.OPEN) {
        sendTerminalFrame(ws, { type: 'refresh' })
      }
    }
    page?.addEventListener('visibilitychange', redrawWhenShown)

    // Client-side write batching — trailing debounce so xterm gets
    // complete TUI redraws in one write() call instead of partial frames
    let writeBuf = ''
    let writeTimer = 0
    // The server pauses the CLI while output it sent is not drawn yet: report
    // what the terminal has drawn, once per DRAWN_REPORT_STEP characters.
    let drawn = 0
    let reported = 0
    const noteDrawn = (length: number) => {
      drawn += length
      if (drawn - reported < DRAWN_REPORT_STEP || ws.readyState !== WebSocket.OPEN) return
      reported = drawn
      sendTerminalFrame(ws, { type: 'drawn', total: drawn })
    }
    const flushWrites = () => {
      if (writeTimer) clearTimeout(writeTimer)
      writeTimer = 0
      if (!current()) {
        writeBuf = ''
        return
      }
      if (writeBuf) {
        const length = writeBuf.length
        term.write(writeBuf, () => noteDrawn(length))
        writeBuf = ''
      }
    }
    retireRef.current = () => {
      flushWrites()
      launch.active = false
      active = false
      page?.removeEventListener('visibilitychange', redrawWhenShown)
      if (writeTimer) clearTimeout(writeTimer)
      writeTimer = 0
      writeBuf = ''
    }

    ws.onmessage = (evt) => {
      if (!current()) return
      try {
        const msg = readTerminalServerFrame(evt.data)
        if (!msg) throw new Error('Invalid terminal response')
        if (msg.type === 'output') {
          setHasOutput(true)
          writeBuf += msg.data
          if (writeTimer) clearTimeout(writeTimer)
          writeTimer = window.setTimeout(flushWrites, 4)
        } else if (msg.type === 'exit') {
          flushWrites()
          term.write(`\r\n\x1b[33m[Process exited with code ${msg.code}]\x1b[0m\r\n`)
          retireConnection()
          setStatus('disconnected')
        } else if (msg.type === 'notice') {
          // Shown above the terminal like the console's other notices, never in the TUI's screen.
          launch.notice = msg.data
          setUsageHint(launch.notice)
        } else if (msg.type === 'wire') {
          const agreed = readWireAnswer('console', msg.wire)
          if (!agreed.ok) {
            setErrorMsg(agreed.refusal.message)
            setStatus('error')
            retireConnection()
          }
        } else if (msg.type === 'error') {
          setErrorMsg(msg.data)
          setStatus('error')
          retireConnection()
        }
      } catch {
        setErrorMsg('Invalid terminal response')
        setStatus('error')
        retireConnection()
      }
    }

    ws.onclose = () => {
      if (!current()) return
      flushWrites()
      retireConnection()
      setStatus((state) => (state === 'error' ? 'error' : 'disconnected'))
    }

    ws.onerror = () => {
      if (!current()) return
      flushWrites()
      retireConnection()
      setStatus('error')
      setErrorMsg('WebSocket connection failed')
    }
  }

  useEffect(() => {
    let disposed = false

    async function init() {
      const { Terminal } = await import('@xterm/xterm')
      const { FitAddon } = await import('@xterm/addon-fit')
      const { ClipboardAddon } = await import('@xterm/addon-clipboard')

      if (disposed || !containerRef.current) return

      const term = new Terminal({
        ...tc.CONSOLE_OPTIONS,
        cursorBlink: true,
        fontFamily: "'Cascadia Code', 'Fira Code', 'JetBrains Mono', 'Consolas', monospace",
        fontSize: 14,
        lineHeight: 1.2,
        theme: {
          background: '#0a0c0f',
          foreground: '#e6edf3',
          cursor: '#58a6ff',
          cursorAccent: '#0a0c0f',
          selectionBackground: '#264f78',
          selectionInactiveBackground: '#264f78',
          selectionForeground: '#e6edf3',
          black: '#484f58',
          red: '#ff7b72',
          green: '#3fb950',
          yellow: '#d29922',
          blue: '#58a6ff',
          magenta: '#bc8cff',
          cyan: '#39d2c0',
          white: '#b1bac4',
          brightBlack: '#6e7681',
          brightRed: '#ffa198',
          brightGreen: '#56d364',
          brightYellow: '#e3b341',
          brightBlue: '#79c0ff',
          brightMagenta: '#d2a8ff',
          brightCyan: '#56d4dd',
          brightWhite: '#f0f6fc',
        },
      })

      const fitAddon = new FitAddon()
      term.loadAddon(fitAddon)
      term.loadAddon(new ClipboardAddon(undefined, tc.createOsc52ClipboardProvider(containerRef.current.ownerDocument)))
      term.open(containerRef.current)
      const disposeConsole = tc.configureConsole(term, containerRef.current)
      fitAddon.fit()

      termRef.current = term
      fitRef.current = fitAddon
      setTerminalReady(true)
      executeDesiredLaunch()

      // Input → WS. onData carries both what the user types or pastes and
      // xterm's own replies to the CLI's queries (device attributes, colours,
      // focus and mouse reports); the user's input is marked. xterm fires onKey
      // just before the key's data, and every console paste goes through paste().
      let byUser = false
      const markUser = () => {
        byUser = true
        queueMicrotask(() => {
          byUser = false
        })
      }
      term.onKey(markUser)
      const paste = term.paste.bind(term)
      term.paste = (text: string) => {
        markUser()
        paste(text)
      }
      // IME text: xterm sends it on a timer after compositionend, without a key event.
      const container = containerRef.current
      const composed = () => {
        byUser = true
        setTimeout(() => {
          byUser = false
        }, 50)
      }
      container.addEventListener('compositionend', composed, true)
      term.onData((data) => {
        const ws = wsRef.current
        if (ws && ws.readyState === WebSocket.OPEN) {
          sendTerminalFrame(ws, { type: 'input', data, ...(byUser ? { user: true as const } : {}) })
        }
      })

      // Resize handling — debounced
      let resizeTimer: ReturnType<typeof setTimeout> | null = null
      const resizeObs = new ResizeObserver(() => {
        if (disposed) return
        if (resizeTimer) clearTimeout(resizeTimer)
        resizeTimer = setTimeout(() => {
          resizeTimer = null
          if (disposed) return
          const prevCols = term.cols
          const prevRows = term.rows
          fitAddon.fit()
          if (term.cols !== prevCols || term.rows !== prevRows) {
            const ws = wsRef.current
            if (ws && ws.readyState === WebSocket.OPEN) {
              sendTerminalFrame(ws, { type: 'resize', cols: term.cols, rows: term.rows })
            }
          }
        }, 150)
      })
      resizeObs.observe(containerRef.current)

      return () => {
        if (resizeTimer) clearTimeout(resizeTimer)
        resizeObs.disconnect()
        container.removeEventListener('compositionend', composed, true)
        disposeConsole()
      }
    }

    let cleanupResize: (() => void) | undefined
    init().then((fn) => {
      if (disposed) fn?.()
      else cleanupResize = fn
    })

    // Listen for external command events (e.g. from Login button on Account card)
    const handleExternalCmd = (e: Event) => {
      const { command, engine: requestedEngine } = (e as CustomEvent).detail ?? {}
      if (!command) return
      if (requestedEngine) {
        const entry = terminalEngines(dashboardEngines.value).find((item) => item.id === requestedEngine)
        if (!entry) return
        selectEngine(entry.id)
      }
      sendCommand(command)
    }
    window.addEventListener('terminal:command', handleExternalCmd)

    return () => {
      disposed = true
      cleanupResize?.()
      window.removeEventListener('terminal:command', handleExternalCmd)
      ++generationRef.current
      retireConnection()
      termRef.current?.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [])

  function handleReconnect() {
    const launch = launchRef.current
    if (launch) requestLaunch({ ...launch, executed: false }, true)
  }

  /** Ask the server for one TUI redraw (terminal.ts `redraw`). */
  function handleRefresh() {
    const ws = wsRef.current
    if (ws && ws.readyState === WebSocket.OPEN) {
      sendTerminalFrame(ws, { type: 'refresh' })
    }
  }

  function sendCommand(cmd: string, notice: string | null = null) {
    if (!engineRef.current) return
    requestLaunch({ command: cmd, engine: engineRef.current, notice, executed: false })
  }

  function requestLaunch(launch: NonNullable<typeof launchRef.current>, force = false) {
    const current = launchRef.current
    if (
      !force &&
      current &&
      current.engine === launch.engine &&
      current.command === launch.command &&
      (!current.executed || current.active)
    )
      return
    launchRef.current = launch
    executeDesiredLaunch()
  }

  async function runQuickCommand(command: QuickCommand) {
    // Inventory can render buttons before its selection effect has run.
    // Synchronize from the same selection that produced this command.
    if (engineRef.current !== (selected?.id ?? null)) selectEngine(selected?.id ?? null)
    if ('exit' in command) {
      sendExit()
      return
    }
    if ('account' in command) {
      setAccountBusy(true)
      setAccountError('')
      setShowAccount(true)
      try {
        if (!engineRef.current) throw new Error('Choose an engine before running an account command')
        await engineAccountAction(engineRef.current, command.account, api)
      } catch (error) {
        setAccountError((error as Error).message)
      } finally {
        setAccountBusy(false)
        codexAccountEventAt.value = Date.now()
      }
      return
    }
    sendCommand(command.launch, command.notice ?? null)
  }

  function sendExit() {
    // Kill terminal session — close WS which kills PTY on server
    launchRef.current = null
    resetConsole()
    setHasOutput(false)
    setStatus('idle')
    setUsageHint(null)
  }

  function selectEngine(id: TerminalEngine | null) {
    setEngine(id)
    if (engineRef.current === id) return
    sendExit()
    engineRef.current = id
    setShowAccount(false)
    setAccountError('')
  }

  return (
    <div class={styles.container}>
      <div class={styles.toolbar}>
        <div class={styles.toolbarLeft}>
          <span
            class={styles.statusDot}
            data-status={
              status === 'connected'
                ? 'connected'
                : status === 'idle'
                  ? 'idle'
                  : status === 'connecting'
                    ? undefined
                    : 'disconnected'
            }
          />
          <span>
            {status === 'idle' && 'Terminal'}
            {status === 'connecting' && 'Connecting...'}
            {status === 'connected' && 'Terminal'}
            {status === 'disconnected' && 'Disconnected'}
            {status === 'error' && (errorMsg || 'Error')}
          </span>
        </div>
        <div class={styles.toolbarRight}>
          {status === 'connected' && (
            <button class={styles.reconnectBtn} onClick={handleRefresh} title="Force TUI redraw (SIGWINCH)">
              <i class="fa-solid fa-arrows-rotate" />
              Refresh
            </button>
          )}
          {(status === 'disconnected' || status === 'error') && (
            <button class={styles.reconnectBtn} onClick={handleReconnect}>
              <i class="fa-solid fa-rotate" />
              Reconnect
            </button>
          )}
        </div>
      </div>

      {
        <div class={styles.quickActions} role="group" aria-label="Terminal actions">
          {engines.length > 0 && (
            <div role="group" aria-label="Terminal engine" class={styles.engineSwitch}>
              {engines.map((entry) => (
                <button
                  type="button"
                  class={styles.quickBtn}
                  key={entry.id}
                  aria-pressed={selected?.id === entry.id}
                  onClick={() => selectEngine(entry.id)}
                >
                  <EngineIcon engine={entry} size={14} />
                  {entry.displayName}
                </button>
              ))}
            </div>
          )}
          {quickCommands(selected).map((qc) => (
            <button
              key={qc.label}
              class={styles.quickBtn}
              disabled={!('exit' in qc) && (accountBusy || status === 'connecting' || !selected?.cli.available)}
              onClick={() => void runQuickCommand(qc)}
              title={qc.label}
            >
              <i class={qc.icon} style={{ color: selected?.color }} aria-hidden="true" />
              {qc.label}
            </button>
          ))}
        </div>
      }

      {usageHint && <div class={styles.notice}>{usageHint}</div>}
      {showAccount && selected && (
        <div class={styles.accountPanel}>
          <button type="button" class={styles.quickBtn} onClick={() => setShowAccount(false)}>
            <i class="fa-solid fa-xmark" aria-hidden="true" /> Close account
          </button>
          {accountError && <p role="alert">{accountError}</p>}
          <EngineCard
            engine={selected}
            refresh={async () => {
              await refreshEngineSnapshots(true, selected.id)
            }}
          />
        </div>
      )}

      <div class={styles.terminalWrapper} ref={containerRef} />

      {(status === 'idle' || (status === 'connected' && !hasOutput)) && (
        <div class={styles.placeholder}>
          {selected ? (
            <pre
              class={styles.placeholderTitle}
              data-terminal-title={selected.console.title}
              role="img"
              aria-label={selected.console.title}
              style={{ fontSize: `min(6px, ${110 / titleBanner.split('\n')[0].length}vw)` }}
            >
              {titleBanner}
            </pre>
          ) : (
            <div role="status">{emptyEngineInventoryMessage()}</div>
          )}
          <div class={styles.placeholderHints}>
            <span>Use the quick actions above to get started</span>
          </div>
          <div class={styles.placeholderShortcuts}>
            <div class={styles.shortcutRow}>
              <kbd>Ctrl+C</kbd> Interrupt / Exit
            </div>
            <div class={styles.shortcutRow}>
              <kbd>Ctrl+V</kbd> Paste
            </div>
          </div>
        </div>
      )}

      {status === 'connecting' && (
        <div class={styles.overlay}>
          <div class={styles.overlayMessage}>
            <i class="fa-solid fa-spinner fa-spin" />
            Connecting to terminal...
          </div>
        </div>
      )}
    </div>
  )
}
