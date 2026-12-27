import { describe, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { configureTerminalClipboard } from '@kamin/bridge-ui/terminal-console/clipboard'

// Minimal document surface: exercises listener ownership and menu actions without
// emulating xterm's renderer (buffer/protocol coverage uses real headless xterm).
class Node {
  children: Node[] = []
  parent?: Node
  className = ''; style: Record<string, string> = {}; disabled = false
  onclick?: () => void
  listeners = new Map<string, EventListener>()
  append(...nodes: Node[]) { nodes.forEach(node => this.appendChild(node)) }
  appendChild(node: Node) { node.parent = this; this.children.push(node); return node }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this) }
  contains(node: Node): boolean { return this === node || this.children.some(child => child.contains(node)) }
  setAttribute() {}
  addEventListener(name: string, handler: EventListener) { this.listeners.set(name, handler) }
  removeEventListener(name: string, handler: EventListener) { if (this.listeners.get(name) === handler) this.listeners.delete(name) }
  getBoundingClientRect() { return { width: 150, height: 90 } }
}
function fixture(readText = vi.fn(async () => 'clipboard'), available = true) {
  const document = Object.assign(new Node(), {
    body: new Node(), createElement: () => new Node(), createTextNode: () => new Node(),
    defaultView: Object.assign(new Node(), { innerWidth: 800, innerHeight: 600, navigator: {} }),
  })
  const container = Object.assign(new Node(), { ownerDocument: document })
  let key!: (event: KeyboardEvent) => boolean
  let selection = ''
  const term = {
    getSelection: () => selection, hasSelection: () => !!selection,
    clearSelection: vi.fn(() => { selection = '' }), selectAll: vi.fn(), focus: vi.fn(), paste: vi.fn(),
    attachCustomKeyEventHandler: (handler: typeof key) => { key = handler },
  }
  const writeText = vi.fn()
  const onClipboardError = vi.fn()
  const dispose = configureTerminalClipboard(term as unknown as Terminal, container as unknown as HTMLElement, { writeText, onClipboardError, readText: available ? readText : undefined })
  const emit = (node: Node, type: string, fields = {}) => {
    const event = { type, preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn(), ...fields }
    node.listeners.get(type)!(event as unknown as Event)
    return event
  }
  const context = () => emit(container, 'contextmenu', { clientX: 790, clientY: 590 })
  return { document, container, term, writeText, readText, onClipboardError, dispose, emit, context,
    key: (fields = {}) => {
      const e = { type: 'keydown', code: 'KeyC', key: 'с', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...fields }
      return { allowed: key(e as unknown as KeyboardEvent), event: e }
    },
    select: (text: string) => { selection = text },
  }
}

describe('console clipboard and context menu', () => {
  it('creates Select All after returning focus to a reporting application', () => {
    const f = fixture()
    f.term.focus.mockImplementation(() => f.select(''))
    f.term.selectAll.mockImplementation(() => f.select('entire terminal'))
    f.context()
    f.document.body.children[0].children[2].onclick!()
    expect(f.term.getSelection()).toBe('entire terminal')
    f.dispose()
  })

  it.each(['c', 'с'])('copies native Ctrl+C in layout %s without forwarding interrupt', key => {
    const f = fixture()
    f.select('exact\r\n  selected text ')
    expect(f.key({ code: '', key, keyCode: 67 }).allowed).toBe(false)
    expect(f.writeText).toHaveBeenCalledExactlyOnceWith('exact\r\n  selected text ')
    expect(f.key({ code: '', key, keyCode: 67 }).allowed).toBe(true)
    f.dispose()
  })

  it('calls a supplied reader as a method of its owner', async () => {
    const f = fixture(vi.fn(async function (this: unknown) { return this ? 'from the owner' : 'owner lost' }))
    f.context()
    f.document.body.children[0].children[1].onclick!()
    await vi.waitFor(() => expect(f.term.paste).toHaveBeenCalledExactlyOnceWith('from the owner'))
    expect(f.onClipboardError).not.toHaveBeenCalled()
    f.dispose()
  })

  it('takes Copy from the terminal selection, preserving its exact bytes across menu focus changes', () => {
    const f = fixture()
    f.select('  terminal\r\nselection  ')
    f.context()
    const copy = f.document.body.children[0].children[0]
    expect(copy.disabled).toBe(false)
    f.select('')
    copy.onclick!()
    expect(f.writeText).toHaveBeenCalledExactlyOnceWith('  terminal\r\nselection  ')
    f.dispose()
  })

  it.each(['', 'text'])('only reads the current clipboard on Paste (%j)', async text => {
    const read = vi.fn(async () => 'before')
    const f = fixture(read)
    f.context()
    const paste = f.document.body.children[0].children[1]
    expect(read).not.toHaveBeenCalled()
    expect(paste.disabled).toBe(false)
    read.mockResolvedValue(text)
    paste.onclick!()
    expect(read).toHaveBeenCalledOnce()
    await Promise.resolve(); await Promise.resolve()
    expect(f.term.paste.mock.calls).toEqual(text ? [[text]] : [])
    f.dispose()
  })

  it('does not request a refused read until click and never pastes a failure', async () => {
    const denied = new Error('permission denied')
    const f = fixture(vi.fn().mockRejectedValue(denied))
    f.context()
    const paste = f.document.body.children[0].children[1]
    expect(f.readText).not.toHaveBeenCalled()
    paste.onclick!()
    await Promise.resolve(); await Promise.resolve()
    expect(f.readText).toHaveBeenCalledOnce()
    expect(f.onClipboardError).toHaveBeenCalledExactlyOnceWith('paste', denied)
    expect(f.term.paste).not.toHaveBeenCalled()
    f.dispose()
  })

  it('reports a refused keyboard copy to the console owner once', async () => {
    const f = fixture()
    const denied = new Error('copy refused')
    f.writeText.mockRejectedValue(denied)
    f.select('selection')
    f.key()
    await vi.waitFor(() => expect(f.onClipboardError).toHaveBeenCalledExactlyOnceWith('copy', denied))
    f.dispose()
  })

  it('uses the virtual key for CEF input without a scan code, across layouts', () => {
    const f = fixture()
    f.select('native CEF selection')
    expect(f.key({ code: '', key: 'с', keyCode: 67 }).allowed).toBe(false)
    expect(f.writeText).toHaveBeenCalledExactlyOnceWith('native CEF selection')
    expect(f.key({ code: '', key: 'с', keyCode: 67 }).allowed).toBe(true)
    expect(f.key({ code: '', key: 'м', keyCode: 86 }).allowed).toBe(false)
    f.select('unrelated shortcut')
    expect(f.key({ code: 'KeyA', keyCode: 67 }).allowed).toBe(true)
    expect(f.writeText).toHaveBeenCalledOnce()
    f.dispose()
  })

  it('copies Ctrl+C selection using the physical key, and otherwise leaves ^C to xterm', () => {
    const f = fixture()
    f.select('selected text')
    const copied = f.key()
    expect(copied.allowed).toBe(false)
    expect(copied.event.preventDefault).toHaveBeenCalledOnce()
    expect(f.writeText).toHaveBeenCalledWith('selected text')
    expect(f.term.clearSelection).toHaveBeenCalledOnce()
    expect(f.key().allowed).toBe(true)
    expect(f.key({ shiftKey: true }).allowed).toBe(false)
    f.dispose()
  })

  it('captures right-click and exposes Copy, Paste, Select All without clipping at the edge', async () => {
    const f = fixture()
    const e = f.context()
    expect(e.preventDefault).toHaveBeenCalledOnce()
    expect(e.stopImmediatePropagation).toHaveBeenCalledOnce()
    const menu = f.document.body.children[0]
    expect(menu.className).toBe('terminal-context-menu')
    expect(f.emit(menu, 'mousedown').preventDefault).toHaveBeenCalledOnce()
    expect(menu.children).toHaveLength(3)
    expect(menu.children[0].disabled).toBe(true)
    expect(menu.children[2].disabled).toBe(false)
    expect(menu.style).toEqual({ left: '650px', top: '510px' })
    menu.children[2].onclick!()
    expect(f.term.selectAll).toHaveBeenCalledOnce()
    expect(f.document.body.children).toHaveLength(0)
    f.select('menu selection'); f.context()
    f.document.body.children[0].children[0].onclick!()
    expect(f.writeText).toHaveBeenCalledWith('menu selection')
    f.context()
    const paste = f.document.body.children[0].children[1]
    await vi.waitFor(() => expect(paste.disabled).toBe(false))
    paste.onclick!()
    await vi.waitFor(() => expect(f.term.paste).toHaveBeenCalledExactlyOnceWith('clipboard'))
    f.dispose()
  })

  it('disables menu Paste without a reader and still accepts Ctrl+V', () => {
    const f = fixture(undefined, false)
    f.context()
    expect(f.document.body.children[0].children[1].disabled).toBe(true)
    expect(f.key({ code: 'KeyV' }).event.preventDefault).not.toHaveBeenCalled()
    f.emit(f.container, 'paste', { clipboardData: { getData: () => 'key' } })
    expect(f.term.paste).toHaveBeenCalledExactlyOnceWith('key')
    f.dispose()
  })

  it('sends native keyboard paste once, with no concurrent clipboard read', () => {
    const f = fixture()
    expect(f.key({ code: 'KeyV', key: 'v' }).allowed).toBe(false)
    expect(f.readText).not.toHaveBeenCalled()
    const event = f.emit(f.container, 'paste', { clipboardData: { getData: () => 'native paste' } })
    expect(event.stopImmediatePropagation).toHaveBeenCalledOnce()
    expect(f.term.paste).toHaveBeenCalledExactlyOnceWith('native paste')
    expect(f.readText).not.toHaveBeenCalled()
    f.dispose()
  })

  it('dismisses on Escape/outside click, replaces menus and removes listeners on unmount', () => {
    const f = fixture()
    f.context(); f.context()
    expect(f.document.body.children).toHaveLength(1)
    f.emit(f.document, 'keydown', { code: '', key: 'Escape' })
    expect(f.document.body.children).toHaveLength(0)
    // The console retains the router until unmount, including the keyup latch.
    expect([...f.document.listeners.keys()].sort()).toEqual(['keydown', 'keyup'])
    f.emit(f.document, 'keyup', { key: 'Escape' })
    f.context(); f.emit(f.document, 'mousedown', { target: new Node() })
    expect(f.document.body.children).toHaveLength(0)
    f.context(); f.dispose()
    expect(f.document.body.children).toHaveLength(0)
    expect(f.document.listeners.size).toBe(0)
    expect(f.container.listeners.size).toBe(0)
  })

  it('does not paste an asynchronous clipboard result after unmount', async () => {
    const f = fixture()
    f.context(); f.document.body.children[0].children[1].onclick!()
    f.dispose()
    await Promise.resolve()
    expect(f.term.paste).not.toHaveBeenCalled()
  })
})
