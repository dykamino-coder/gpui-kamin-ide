// The browser a dashboard console runs in: its box, xterm and the socket. The
// server suite installs only server dependencies, so xterm itself is a stand-in.
import { vi } from 'vitest'

type Listener = (event: any) => void

class PageNode {
  children: PageNode[] = []
  parent?: PageNode
  dataset: Record<string, string> = {}
  classList = { add: () => {}, remove: () => {} }
  style = {}
  className = ''
  disabled = false
  onclick?: () => void
  listeners = new Map<string, Listener>()
  append(...nodes: PageNode[]) {
    nodes.forEach((node) => this.appendChild(node))
  }
  appendChild(node: PageNode) {
    node.parent = this
    this.children.push(node)
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
  }
  setAttribute() {}
  contains(node: PageNode): boolean {
    return node === this || this.children.some((child) => child.contains(node))
  }
  addEventListener(name: string, callback: Listener) {
    this.listeners.set(name, callback)
  }
  removeEventListener(name: string, callback: Listener) {
    if (this.listeners.get(name) === callback) this.listeners.delete(name)
  }
  getBoundingClientRect() {
    return { width: 150, height: 90 }
  }
}

export function createPage() {
  const clipboard = { readText: vi.fn(async () => 'pasted'), writeText: vi.fn(async () => {}) }
  const page = Object.assign(new PageNode(), {
    visibilityState: 'visible',
    body: new PageNode(),
    createElement: () => new PageNode(),
    createTextNode: () => new PageNode(),
    defaultView: Object.assign(new PageNode(), {
      innerWidth: 800,
      innerHeight: 600,
      navigator: { clipboard, platform: 'Win32' },
    }),
  })
  return { page, clipboard, container: Object.assign(new PageNode(), { ownerDocument: page }) }
}

/** What the last opened terminal and socket of a test are. */
export const browser = {
  term: null as any,
  options: null as any,
  osc52: null as any,
  ws: null as any,
  parsed: () => {},
  resize: () => {},
  unsubscribed: vi.fn(),
  unobserved: vi.fn(),
}

const subscription = () => ({ dispose: browser.unsubscribed })

export const xterm = {
  Terminal: class {
    cols = 80
    rows = 24
    selection = ''
    input?: (data: string) => void
    keyPressed?: () => void
    modes = { mouseTrackingMode: 'none' }
    buffer = { active: { type: 'normal', baseY: 0 }, onBufferChange: subscription }
    key?: (event: unknown) => boolean
    constructor(options: unknown) {
      browser.options = options
      browser.term = this
    }
    loadAddon() {}
    open() {}
    focus() {}
    clear() {}
    dispose = vi.fn()
    reset = vi.fn()
    focus = vi.fn()
    selectAll = vi.fn()
    write = vi.fn((_text: string, done?: () => void) => done?.())
    onData(callback: (data: string) => void) {
      this.input = callback
    }
    onKey(callback: () => void) {
      this.keyPressed = callback
    }
    onWriteParsed(callback: () => void) {
      browser.parsed = callback
      return subscription()
    }
    onScroll = subscription
    onResize = subscription
    attachCustomKeyEventHandler(callback: (event: unknown) => boolean) {
      this.key = callback
    }
    attachCustomWheelEventHandler() {}
    getSelection() {
      return this.selection
    }
    hasSelection() {
      return !!this.selection
    }
    clearSelection() {
      this.selection = ''
    }
    paste(text: string) {
      this.input?.(text)
    }
  },
}

export const fitAddon = {
  FitAddon: class {
    fit() {}
  },
}

export const clipboardAddon = {
  ClipboardAddon: class {
    constructor(_base64: unknown, provider: unknown) {
      browser.osc52 = provider
    }
  },
}

/** Puts the browser's globals in place; `vi.unstubAllGlobals()` takes them away. */
export function stubBrowser(): void {
  Object.assign(browser, { term: null, options: null, osc52: null, ws: null })
  browser.unsubscribed.mockClear()
  browser.unobserved.mockClear()
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:9999' })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        browser.resize = callback
      }
      observe() {}
      disconnect = browser.unobserved
    },
  )
  vi.stubGlobal(
    'WebSocket',
    class {
      static OPEN = 1
      readyState = 1
      send = vi.fn()
      onclose?: () => void
      constructor(public url: string) {
        browser.ws = this
      }
      close = vi.fn(() => this.onclose?.())
    },
  )
}

/** A frame of the server on the current socket. */
export const receive = (frame: object, ws = browser.ws) => ws.onmessage({ data: JSON.stringify(frame) })
