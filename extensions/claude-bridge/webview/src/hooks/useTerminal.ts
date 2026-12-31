import { useEffect, useRef, useState } from 'preact/hooks'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { SerializeAddon } from '@xterm/addon-serialize'
import { ClipboardAddon } from '@xterm/addon-clipboard'
import { CONSOLE_OPTIONS, configureConsole, createOsc52ClipboardProvider } from '@kamin/bridge-ui/terminal-console/index'
import '@kamin/bridge-ui/terminal-console/console.css'
import { buildTerminalTheme } from '../theme/terminal-theme'
import { resolvedTheme, themeNonce } from '../theme/apply-theme'
import { consoleClipboard } from '../lib/clipboard'
import { rememberWriter } from '../lib/chat-focus'
import { askHost } from '../lib/page-shown'
import { sendKeys } from '../lib/console-input'
import { useBridge } from './useBridge'
import { terminalRegistry, createTerminalEntry, releaseTerminalEntry, queueTerminalOutput } from '../signals/terminal-registry'
import { consolesHosted, holdColdOutput, takeColdOutput } from '../signals/terminal-cold'
import { terminalSnapshots } from '../signals/terminal-snapshots'
import { terminalAtBottom } from '../signals/ui'
import { activeTabId } from '../signals/tabs'
import { followConsoleFont } from './terminal-font'
import { enableTerminalRenderer } from './terminal-renderer'

/** True once the terminal buffer holds ANY non-blank line — used to keep the
 *  "Connecting…" overlay up until the console actually has something to show
 *  (an empty black panel reads as "frozen"). Cheap: scans only until the first
 *  non-empty line, and it's only called before the first real content lands. */
function terminalHasVisibleContent(term: Terminal): boolean {
  const buf = term.buffer.active
  const len = buf.length
  for (let i = 0; i < len; i++) {
    const line = buf.getLine(i)
    if (line && line.translateToString(true).trim() !== '') return true
  }
  return false
}

/** A CLI draws its first screen for the width it was started with and again for
 *  the width of this page; the server asks a running one to repaint, 150 ms apart.
 *  Between the two the lines are torn. The screen is shown when it rests. */
const RESTS_MS = 200
const LONGEST_MS = 600

export interface TerminalRefs {
  containerRef: { current: HTMLDivElement | null }
  terminalRef: { current: Terminal | null }
  fitAddonRef: { current: FitAddon | null }
  /** False until the terminal has received its first content (a restored
   *  snapshot or the first PTY stream chunk) — drives a "Connecting…" overlay so
   *  a fresh session's attach window isn't just a blank black surface. */
  hasOutput: boolean
}

export function useTerminal(tabId: string, zen = false, logOnly = false): TerminalRefs {
  const bridge = useBridge()
  // Preact useRef with explicit null initial value — cast to avoid undefined in type
  const containerRef = useRef<HTMLDivElement>(null) as { current: HTMLDivElement | null }
  const terminalRef = useRef<Terminal>(null) as { current: Terminal | null }
  const fitAddonRef = useRef<FitAddon>(null) as { current: FitAddon | null }
  const [hasOutput, setHasOutput] = useState(false)

  useEffect(() => {
    const container = containerRef.current
    if (!container || terminalRef.current) return

    setHasOutput(false)
    const terminal = new Terminal({
      // Match KaminIDE's native terminal (TerminalSession): --font-mono @ 13px.
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim()
        || "var(--font-mono)",
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: !zen,
      cursorStyle: 'block',
      theme: buildTerminalTheme(),
      ...CONSOLE_OPTIONS,
    })

    const fitAddon = new FitAddon()
    terminal.loadAddon(fitAddon)
    terminal.loadAddon(new WebLinksAddon())
    terminal.loadAddon(new ClipboardAddon(undefined, createOsc52ClipboardProvider(container.ownerDocument, {
      writeText: text => bridge.writeClipboard(text),
    })))

    // A document-local remount cache, not durable CEF/app persistence.
    const serializeAddon = new SerializeAddon()
    terminal.loadAddon(serializeAddon)
    terminal.open(container)
    const disposeConsole = configureConsole(terminal, container, {
      ...consoleClipboard(bridge),
      handleKey: (ev: KeyboardEvent): boolean => {
        // CEF keydown uses the initial layout; printable input arrives through
        // keypress with the Unicode character supplied by the native shell.
        if (ev.key.length === 1 && !ev.ctrlKey && !ev.altKey && !ev.metaKey) return false

        // Focused native input owns Escape, including while a picker has a
        // pending receipt. The global chat cancellation handler already leaves
        // xterm's textarea alone; suppressing Escape here would swallow it.
        return true
      },
    })
    fitAddon.fit()

    // Clear the "Connecting…" overlay only once the terminal has REAL visible
    // content (restored snapshot or actual PTY output). Gate on visible text —
    // NOT on any write (a bare cursor-move/clear escape carries no text) and NOT
    // on a timer: an empty black console reads as "frozen", so the spinner must
    // stay up until something actually paints (a spinning overlay looks like
    // loading; a blank panel looks hung). onWriteParsed is a read-only observer.
    let drawing: { since: number; timer: ReturnType<typeof setTimeout> } | undefined
    const firstOutput = terminal.onWriteParsed(() => {
      if (!terminalHasVisibleContent(terminal)) return
      const now = performance.now()
      const since = drawing?.since ?? now
      clearTimeout(drawing?.timer)
      const show = (): void => { setHasOutput(true); firstOutput.dispose() }
      const wait = Math.min(RESTS_MS, since + LONGEST_MS - now)
      // A log is never drawn again, and a screen of this page was whole already.
      if (logOnly || restored || wait <= 0) return show()
      drawing = { since, timer: setTimeout(show, wait) }
    })

    // Output that arrived while this console had no live terminal (W12). Past
    // its bound the held text and the snapshot are gone: the CLI redraws.
    const held = takeColdOutput(tabId)

    // Restore a prior mount in this document before attaching PTY output.
    // Document recreation/restart starts fresh; reconnect clears this cache.
    let restored = false
    try {
      const stored = held?.lost ? undefined : terminalSnapshots.get(tabId)
      // Restore application mouse modes together with the screen contents.
      if (stored) { restored = true; terminal.write(stored) }
    } catch { /* malformed historical snapshot */ }

    // Все видимые чаты Zen вместе обходятся без контекстов WebGL.
    const disposeRenderer = zen ? undefined : enableTerminalRenderer(terminal)
    if (zen) terminal.attachCustomWheelEventHandler(() => terminal.buffer.active.baseY > 0)
    const leaveFont = followConsoleFont(terminal, document.fonts, () => {
      // A hidden console is fitted when it is shown.
      if (container.clientWidth > 0 && container.clientHeight > 0) fitAddon.fit()
    })

    // xterm consumes printable keys itself, sometimes without a DOM input.
    // Its automatic replies also produce onData and must not count as typing.
    terminal.onKey?.(({ key }) => {
      if (key && !/[\x00-\x1f\x7f]/.test(key) && container.hasAttribute('data-chat-console')) {
        rememberWriter(tabId, false)
      }
    })

    // Forward terminal input to server. The terminal also answers the CLI by itself.
    terminal.onData((data: string) => {
      if ((zen || logOnly) && (document.hidden || activeTabId.peek() !== tabId || (logOnly && data !== '\x03'))) return
      sendKeys(bridge, tabId, data)
    })

    // Forward terminal resize to server
    const tellSize = (cols: number, rows: number): void => askHost(() => bridge.resize(tabId, cols, rows))
    terminal.onResize(({ cols, rows }) => tellSize(cols, rows))

    // Track scroll position for the "Scroll down" pill above the input bar.
    // Only meaningful for the active tab — inactive tabs stay true.
    function checkAtBottom(): void {
      if (activeTabId.value !== tabId) return
      const buf = terminal.buffer.active
      terminalAtBottom.value = buf.viewportY >= buf.baseY
    }
    terminal.onScroll(checkAtBottom)
    // xterm's .onScroll can miss user-driven mousewheel scroll in some setups —
    // listen on the native viewport element as a belt-and-suspenders fallback.
    const viewportEl = container.querySelector('.xterm-viewport') as HTMLElement | null
    if (viewportEl) {
      viewportEl.addEventListener('scroll', checkAtBottom, { passive: true })
    }

    // One shared tick checkpoints only parsed writes. Snapshot payloads never
    // enter the UI state API or a multi-tab IPC serialization.
    const snapshot = zen ? undefined : terminalSnapshots.attach(tabId, scrollback => serializeAddon.serialize({ scrollback }))
    const snapshotDirty = terminal.onWriteParsed(() => {
      if (!terminalRegistry.get(tabId)?.needsClear) snapshot?.markDirty()
    })
    terminalRef.current = terminal
    fitAddonRef.current = fitAddon

    // Register in global registry for bridge.onOutput routing
    const entry = createTerminalEntry(terminal, fitAddon)
    terminalRegistry.set(tabId, entry)
    if (held) {
      for (const chunk of held.chunks) queueTerminalOutput(tabId, entry, chunk.data, chunk.mark)
      if (held.needsClear) entry.needsClear = true
    }

    // Send initial size
    tellSize(terminal.cols, terminal.rows)
    let redrawTimer: ReturnType<typeof setTimeout> | null = null
    if (held?.lost) {
      terminal.write('\x1b[90m[Console output while this console was not shown is too large to keep; the CLI redraws its screen]\x1b[0m\r\n')
      // A size change makes a terminal CLI repaint its whole screen.
      const { cols, rows } = terminal
      if (cols > 2) {
        tellSize(cols - 1, rows)
        redrawTimer = setTimeout(() => { redrawTimer = null; tellSize(terminal.cols, terminal.rows) }, 150)
      }
    }

    return () => {
      snapshotDirty.dispose()
      snapshot?.detach() // close invalidates the owner before this cleanup

      clearTimeout(drawing?.timer)
      try { firstOutput.dispose() } catch { /* already disposed */ }
      if (redrawTimer) clearTimeout(redrawTimer)
      // Output not handed to xterm yet waits for the next mount (W12).
      if (terminalRegistry.get(tabId) === entry && entry.pendingOutput.length && consolesHosted())
        holdColdOutput(tabId, entry.pendingOutput.join(''))
      // This view no longer draws the console: no CLI waits for it.
      releaseTerminalEntry(tabId, entry)
      // Dispose the GPU renderer first — terminal.dispose() will release
      // the addon, but explicit dispose surfaces WebGL context release
      // immediately so a fast tab-recreate doesn't pile up zombie GL
      // contexts.
      leaveFont()
      disposeRenderer?.()
      disposeConsole()
      try { serializeAddon.dispose() } catch { /* ignore */ }
      terminal.dispose()
      terminalRef.current = null
      fitAddonRef.current = null
    }
  }, [tabId, zen, logOnly])

  // Live theme switching — when the user toggles dark/light/system the CSS
  // variables on <html> change first, then this effect rebuilds the
  // xterm palette from the new computed values. Two RAFs let the
  // browser actually paint the new variables before getComputedStyle
  // reads them (one frame is sometimes enough but Chromium occasionally
  // batches the var update past the first rAF).
  useEffect(() => {
    const _theme = resolvedTheme.value
    void _theme
    void themeNonce.value // also rebuild on a same-kind theme swap (Kamin↔Bridge)
    const apply = () => {
      const t = terminalRef.current
      if (!t) return
      t.options.theme = buildTerminalTheme()
    }
    requestAnimationFrame(() => requestAnimationFrame(apply))
  }, [resolvedTheme.value, themeNonce.value])

  return { containerRef, terminalRef, fitAddonRef, hasOutput }
}
