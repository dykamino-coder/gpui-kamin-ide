// The console's terminal: xterm with the shared console behaviour, the user's
// input told apart from xterm's own replies, and its size.
import * as tc from '@kamin/bridge-ui/terminal-console/index'

const RESIZE_SETTLE_MS = 150
const COMPOSED_INPUT_MS = 50

// Dashboard theme changes are atomic on <html>. Keep the screen buffer, selection
// and PTY intact, including when a console is open in a separate document.
function palette(page: Document) {
  return tc.consolePalette(page.defaultView?.getComputedStyle?.(page.documentElement))
}

function followPalette(page: Document, repaint: () => void) {
  const Observer = page.defaultView?.MutationObserver
  if (!Observer) return () => {}
  const observer = new Observer(repaint)
  observer.observe(page.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}

export interface ConsoleSize {
  cols: number
  rows: number
}

interface ViewHost {
  /** `byUser`: typed or pasted, not xterm's answer to a query of the CLI. */
  input(data: string, byUser: boolean): void
  resized(size: ConsoleSize): void
}

export interface ConsoleView {
  /** `drawn` hears when the terminal has taken the text in. */
  write(text: string, drawn?: () => void): void
  /** Empties the terminal once everything written before has been drawn. */
  clear(done: () => void): void
  /** Fits the terminal into its box. */
  fit(): ConsoleSize
  /** The keyboard goes to the terminal. */
  focus(): void
  /** Hears each time the page is shown again. */
  onShown(listener: () => void): () => void
  dispose(): void
}

/** Opens the terminal in `container`; undefined when the page let it go first. */
export async function openConsoleView(
  container: HTMLElement,
  host: ViewHost,
  signal: AbortSignal,
): Promise<ConsoleView | undefined> {
  const [{ Terminal }, { FitAddon }, { ClipboardAddon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/addon-clipboard'),
  ])
  if (signal.aborted) return undefined
  const page = container.ownerDocument
  const term = new Terminal({
    ...tc.CONSOLE_OPTIONS,
    cursorBlink: true,
    fontFamily: "'Cascadia Code', 'Fira Code', 'JetBrains Mono', 'Consolas', monospace",
    fontSize: 14,
    lineHeight: 1.2,
    theme: palette(page),
  })
  const fitAddon = new FitAddon()
  term.loadAddon(fitAddon)
  term.loadAddon(new ClipboardAddon(undefined, tc.createOsc52ClipboardProvider(page)))
  term.open(container)
  const disposeConsole = tc.configureConsole(term, container)
  const fit = (): ConsoleSize => {
    fitAddon.fit()
    return { cols: term.cols, rows: term.rows }
  }
  fit()
  const stopPalette = followPalette(page, () => {
    term.options.theme = palette(page)
  })
  const stopInput = readInput(term, container, host.input)
  const stopResize = followSize(container, () => {
    const { cols, rows } = term
    const size = fit()
    if (size.cols !== cols || size.rows !== rows) host.resized(size)
  })
  return {
    write: (text, drawn) => term.write(text, drawn),
    // reset() does not clear xterm's asynchronous parser queue: drain it first.
    clear: (done) =>
      term.write('', () => {
        if (signal.aborted) return
        term.reset()
        done()
      }),
    fit,
    focus: () => term.focus(),
    onShown(listener) {
      const changed = () => page.visibilityState === 'visible' && listener()
      page.addEventListener('visibilitychange', changed)
      return () => page.removeEventListener('visibilitychange', changed)
    },
    dispose() {
      stopPalette()
      stopResize()
      stopInput()
      disposeConsole()
      term.dispose()
    },
  }
}

/** `onData` carries both what the user types or pastes and xterm's replies to
 *  the CLI (device attributes, colours, focus and mouse reports). xterm fires
 *  onKey just before the key's data; every console paste goes through paste(). */
function readInput(term: import('@xterm/xterm').Terminal, container: HTMLElement, input: ViewHost['input']) {
  let byUser = false
  const markUser = (until: (end: () => void) => void) => {
    byUser = true
    until(() => (byUser = false))
  }
  term.onKey(() => markUser(queueMicrotask))
  const paste = term.paste.bind(term)
  term.paste = (text: string) => {
    markUser(queueMicrotask)
    paste(text)
  }
  // IME text comes on a timer after compositionend, without a key event.
  const composed = () => markUser((end) => setTimeout(end, COMPOSED_INPUT_MS))
  container.addEventListener('compositionend', composed, true)
  term.onData((data) => input(data, byUser))
  return () => container.removeEventListener('compositionend', composed, true)
}

function followSize(container: HTMLElement, settled: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const observer = new ResizeObserver(() => {
    clearTimeout(timer)
    timer = setTimeout(settled, RESIZE_SETTLE_MS)
  })
  observer.observe(container)
  return () => {
    clearTimeout(timer)
    observer.disconnect()
  }
}
