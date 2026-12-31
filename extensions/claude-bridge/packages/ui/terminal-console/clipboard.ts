import type { ConsoleClipboardTerminal } from './types'
import { domButton } from '../button'
import { copyText } from '../copy-text'
import { escapePriority, registerEscapeLayer, retainEscapeRouter } from '../escape-router'

export interface ClipboardOptions {
  writeText?: (text: string) => unknown
  readText?: () => Promise<string>
  onClipboardError?: (action: 'paste' | 'copy', error: unknown) => void
  handleKey?: (event: KeyboardEvent) => boolean
}

const openMenus = new WeakMap<Document, () => void>()

async function writeClipboard(document: Document, options: ClipboardOptions, text: string): Promise<void> {
  if (options.writeText) await options.writeText(text)
  else await copyText(document, text)
}

/** OSC 52 writes through the same clipboard as the menu. The PTY may not read it. */
export function createOsc52ClipboardProvider(document: Document, options: ClipboardOptions = {}) {
  return {
    readText: () => '',
    writeText: (selection: string, text: string): void | Promise<void> => {
      if (selection === 'c' || selection === '') return writeClipboard(document, options, text)
    },
  }
}

/** One clipboard/menu policy for the console. Native paste is the sole keyboard
 * paste path, avoiding a second send from an asynchronous clipboard read. */
export function configureTerminalClipboard(
  terminal: ConsoleClipboardTerminal,
  container: HTMLElement,
  options: ClipboardOptions = {},
): () => void {
  const document = container.ownerDocument
  const releaseRouter = retainEscapeRouter(document)
  const clipboard = document.defaultView?.navigator.clipboard
  const report = (action: 'paste' | 'copy', error: unknown): void => {
    if (disposed) return
    if (options.onClipboardError) options.onClipboardError(action, error)
    else console.warn('[console] Clipboard action failed:', action, error)
  }
  const copy = (text: string): void => {
    void writeClipboard(document, options, text).catch(error => report('copy', error))
  }
  const copySelection = (): boolean => {
    const text = terminal.getSelection()
    if (!text) return false
    copy(text)
    terminal.clearSelection()
    return true
  }
  // Permission and clipboard contents can change while the menu is open.
  const read = options.readText?.bind(options) ?? clipboard?.readText?.bind(clipboard)
  const readClipboard = async (): Promise<void> => {
    if (!read || disposed) return
    let text: string
    try {
      text = await read()
    } catch (error) {
      report('paste', error)
      return
    }
    if (text && !disposed) terminal.paste(text)
  }
  let disposed = false
  const paste = (event: ClipboardEvent): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
    const text = event.clipboardData?.getData('text/plain')
    if (text) terminal.paste(text)
    else void readClipboard()
  }
  container.addEventListener('paste', paste, true)
  terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true
    if (event.ctrlKey && !event.altKey && !event.metaKey) {
      // CEF can omit code when native input has no scan code. Its Windows
      // virtual key remains layout independent even when key is Cyrillic.
      const code = event.code || ({ 67: 'KeyC', 86: 'KeyV', 88: 'KeyX' } as Record<number, string>)[event.keyCode]
      if (code === 'KeyC' || code === 'KeyX') {
        if (copySelection() || (code === 'KeyC' && event.shiftKey)) {
          event.preventDefault()
          event.stopPropagation()
          return false
        }
      }
      if (code === 'KeyV') return false
    }
    return options.handleKey?.(event) ?? true
  })

  let dismissMenu: (() => void) | undefined
  const contextMenu = (event: MouseEvent): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
    openMenus.get(document)?.()
    const menu = document.createElement('div')
    const selection = terminal.hasSelection() ? terminal.getSelection() : ''
    let closed = false
    menu.className = 'terminal-context-menu'
    menu.setAttribute('role', 'menu')
    // Keep xterm focused: DEC 1004 blur/focus can make the CLI repaint and
    // clear Select All after the action has already created its selection.
    menu.addEventListener('mousedown', (event) => event.preventDefault())
    let releaseEscape: (() => void) | undefined
    const close = (): void => {
      if (closed) return
      closed = true
      releaseEscape?.()
      menu.remove()
      document.removeEventListener('mousedown', outside, true)
      if (openMenus.get(document) === close) openMenus.delete(document)
      dismissMenu = undefined
    }
    const outside = (event: MouseEvent): void => {
      if (!menu.contains(event.target as Node)) close()
    }
    const item = (label: string, icon: string, action: () => void, disabled = false): HTMLButtonElement => {
      const button = domButton(document, 'ghost', 'compact')
      button.setAttribute('role', 'menuitem')
      button.disabled = disabled
      const glyph = document.createElement('i')
      glyph.className = `fas fa-${icon}`
      glyph.setAttribute('aria-hidden', 'true')
      button.append(glyph, document.createTextNode(label))
      button.onclick = () => {
        close()
        // Focus reporting is terminal input and can clear an existing selection.
        // Restore focus before Select All creates the selection to preserve it.
        terminal.focus()
        action()
      }
      menu.appendChild(button)
      return button
    }
    item(
      'Copy',
      'copy',
      () => {
        if (selection) {
          copy(selection)
          terminal.clearSelection()
        }
      },
      !selection,
    )
    item('Paste', 'paste', () => void readClipboard(), !read)
    item('Select All', 'check-double', () => terminal.selectAll())
    document.body.appendChild(menu)
    const bounds = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(0, Math.min(event.clientX, (document.defaultView?.innerWidth ?? event.clientX + bounds.width) - bounds.width))}px`
    menu.style.top = `${Math.max(0, Math.min(event.clientY, (document.defaultView?.innerHeight ?? event.clientY + bounds.height) - bounds.height))}px`
    document.addEventListener('mousedown', outside, true)
    releaseEscape = registerEscapeLayer(
      escapePriority.menu,
      () => {
        close()
        terminal.focus()
      },
      () => menu,
      document,
    )
    openMenus.set(document, close)
    dismissMenu = close
  }
  container.addEventListener('contextmenu', contextMenu, true)

  return () => {
    disposed = true
    dismissMenu?.()
    releaseRouter()
    container.removeEventListener('paste', paste, true)
    container.removeEventListener('contextmenu', contextMenu, true)
  }
}
