import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellGroup } from './ShellGroup'

const h = vi.hoisted(() => {
  class Node {
    children: Node[] = []
    parent?: Node
    dataset: Record<string, string> = {}
    classList = { add: vi.fn(), remove: vi.fn() }
    style = {}
    className = ''
    disabled = false
    onclick?: () => void
    listeners = new Map<string, (event: any) => void>()
    append(...nodes: Node[]) {
      nodes.forEach((node) => this.appendChild(node))
    }
    appendChild(node: Node) {
      node.parent = this
      this.children.push(node)
    }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
    }
    setAttribute() {}
    contains(node: Node): boolean {
      return node === this || this.children.some((child) => child.contains(node))
    }
    addEventListener(name: string, callback: (event: any) => void) {
      this.listeners.set(name, callback)
    }
    removeEventListener(name: string, callback: (event: any) => void) {
      if (this.listeners.get(name) === callback) this.listeners.delete(name)
    }
    getBoundingClientRect() {
      return { width: 150, height: 90 }
    }
  }
  const clipboard = { readText: vi.fn(async () => 'pasted'), writeText: vi.fn(async () => {}) }
  const document = Object.assign(new Node(), {
    body: new Node(),
    createElement: () => new Node(),
    createTextNode: () => new Node(),
    defaultView: Object.assign(new Node(), {
      innerWidth: 800,
      innerHeight: 600,
      navigator: { clipboard, platform: 'Win32' },
    }),
  })
  const container = Object.assign(new Node(), { ownerDocument: document })
  return {
    Node,
    document,
    container,
    clipboard,
    refs: 0,
    refOverrides: {} as Record<number, unknown>,
    createdRefs: [] as Array<{ current: unknown }>,
    effectIndex: 0,
    delayedEffects: new Set<number>(),
    pendingEffects: [] as Array<() => void>,
    states: 0,
    stateOverrides: {} as Record<number, unknown>,
    setters: [] as Array<ReturnType<typeof vi.fn>>,
    effects: [] as Array<() => void>,
    term: null as any,
    window: new Node(),
    ws: null as any,
    disconnect: vi.fn(),
    resize: null as null | (() => void),
    disposeSubscription: vi.fn(),
    options: null as any,
    osc52: null as any,
    parsed: null as null | (() => void),
  }
})
// The server suite installs only server dependencies; dashboard rendering is mocked.
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
vi.mock('preact/jsx-runtime', () => ({
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
  jsxDEV: (type: unknown, props: unknown) => ({ type, props }),
}))
vi.mock('preact/jsx-dev-runtime', () => ({
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
  jsxDEV: (type: unknown, props: unknown) => ({ type, props }),
}))
vi.mock('preact/hooks', () => ({
  useRef: (value: unknown) => {
    const index = h.refs++
    const ref = { current: index in h.refOverrides ? h.refOverrides[index] : index === 0 ? h.container : value }
    h.createdRefs[index] = ref
    return ref
  },
  useState: (value: unknown) => {
    const set = vi.fn()
    h.setters[h.states] = set
    return [h.stateOverrides[h.states++] ?? value, set]
  },
  useEffect: (fn: () => () => void) => {
    const run = () => h.effects.push(fn() ?? (() => {}))
    if (h.delayedEffects.has(h.effectIndex++)) h.pendingEffects.push(run)
    else run()
  },
}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    selection = ''
    input?: (data: string) => void
    modes = { mouseTrackingMode: 'none' }
    buffer = { active: { type: 'normal', baseY: 0 }, onBufferChange: () => ({ dispose: h.disposeSubscription }) }
    key?: (event: KeyboardEvent) => boolean
    wheel?: (event: WheelEvent) => boolean
    constructor(options: unknown) {
      h.options = options
      h.term = this
    }
    loadAddon() {}
    open() {}
    focus() {}
    dispose = vi.fn()
    onData(callback: (data: string) => void) {
      this.input = callback
    }
    keyPressed?: () => void
    onKey(callback: () => void) {
      this.keyPressed = callback
    }
    onWriteParsed(callback: () => void) {
      h.parsed = callback
      return { dispose: h.disposeSubscription }
    }
    onScroll() {
      return { dispose: h.disposeSubscription }
    }
    onResize() {
      return { dispose: h.disposeSubscription }
    }
    attachCustomKeyEventHandler(callback: typeof this.key) {
      this.key = callback
    }
    attachCustomWheelEventHandler(callback: typeof this.wheel) {
      this.wheel = callback
    }
    getSelection() {
      return this.selection
    }
    hasSelection() {
      return !!this.selection
    }
    clearSelection() {
      this.selection = ''
    }
    selectAll = vi.fn()
    paste(text: string) {
      this.input?.(text)
    }
    reset = vi.fn()
    clear() {}
    write = vi.fn((_text: string, callback?: () => void) => callback?.())
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}))
vi.mock('@xterm/addon-clipboard', () => ({
  ClipboardAddon: class {
    constructor(_base64: unknown, provider: unknown) {
      h.osc52 = provider
    }
  },
}))
vi.mock('../dashboard/EngineCards', () => ({ EngineCard: () => null, EngineIcon: () => null }))
import { Terminal } from './Terminal'
import { dashboardEngines } from '../../signals/engines'
import { ADMIN_ENGINES } from '../../../../core/engine/engines'
import { api } from '../../services/api-client'
import { EngineCard } from '../dashboard/EngineCards'
import { cases, snapshot, expectSnapshot } from '../../../test-fixtures/engine-snapshots.test-support'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(api, 'getEngines').mockResolvedValue({ engines: [] })
  vi.useFakeTimers()
  h.refs = 0
  h.refOverrides = {}
  h.createdRefs = []
  h.effectIndex = 0
  h.delayedEffects.clear()
  h.pendingEffects = []
  h.states = 0
  h.stateOverrides = {}
  dashboardEngines.value = ADMIN_ENGINES.map((entry) => ({
    ...entry,
    capabilities: entry.admin,
    enabled: true,
    cli: { available: true, version: 'fixture', reason: null },
    account: { loggedIn: false, error: null },
  }))
  h.term = null
  h.osc52 = null
  h.ws = null
  h.disposeSubscription.mockClear()
  h.disconnect.mockClear()
  h.clipboard.writeText.mockClear()
  vi.stubGlobal('window', Object.assign(h.window, { setTimeout }))
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:9999' })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        h.resize = callback
      }
      observe() {}
      disconnect = h.disconnect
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
        h.ws = this
      }
      close = vi.fn(() => {
        this.onclose?.()
      })
    },
  )
})
afterEach(() => {
  h.effects.splice(0).forEach((cleanup) => cleanup())
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const event = (fields = {}) => ({
  preventDefault: vi.fn(),
  stopImmediatePropagation: vi.fn(),
  stopPropagation: vi.fn(),
  ...fields,
})
async function mount() {
  const tree = Terminal()
  await vi.dynamicImportSettled()
  return tree
}

it.each(cases)(
  '$id/$group/terminal: addressedFirst=$addressedFirst firstCompletesFirst=$firstCompletesFirst',
  async ({ id, group, addressedFirst, firstCompletesFirst }) => {
    dashboardEngines.value = [snapshot(id)]
    h.stateOverrides = { 4: id, 5: true }
    const tree = await mount()
    let card: any
    const visit = (node: any) => {
      if (!node || typeof node !== 'object') return
      if (node.type === EngineCard) card = node
      for (const child of [node.props?.children].flat(Infinity)) visit(child)
    }
    visit(tree)
    expect(card).toBeDefined()
    const pending: Array<(value: { engines: DashboardEngine[] }) => void> = []
    vi.mocked(api.getEngines).mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
    let manual: Promise<void>
    if (addressedFirst) {
      manual = card.props.refresh()
      vi.advanceTimersByTime(30_000)
    } else {
      vi.advanceTimersByTime(30_000)
      manual = card.props.refresh()
    }
    expect(pending).toHaveLength(2)
    const results = addressedFirst ? [snapshot(id, group), snapshot(id)] : [snapshot(id), snapshot(id, group)]
    for (const index of firstCompletesFirst ? [0, 1] : [1, 0]) {
      pending[index]!({ engines: [results[index]!] })
      await Promise.resolve()
    }
    await manual
    expectSnapshot(dashboardEngines.value[0]!, group)
  },
)

describe('dashboard terminal shared console integration', () => {
  function button(tree: any, label: string): any {
    if (tree?.type === 'button' && (tree.props.title === label || [tree.props.children].flat().includes(label)))
      return tree
    for (const child of [tree?.props?.children].flat(Infinity)) {
      if (child && typeof child === 'object') {
        const found = button(child, label)
        if (found) return found
      }
    }
  }

  it.each(['early', 'connecting', 'connected'])(
    'keeps an explicit default selection through inventory reorder (%s)',
    async (phase) => {
      const codex = dashboardEngines.value.find((entry) => entry.id === 'codex')!
      dashboardEngines.value = [codex, ...dashboardEngines.value.filter((entry) => entry.id !== 'codex')]
      const tree = Terminal()
      button(tree, codex.displayName).props.onClick()
      const selection = h.setters[4]!.mock.calls.at(-1)?.[0]
      expect(selection).toBe('codex')
      button(tree, 'Usage').props.onClick()
      if (phase !== 'early') await vi.dynamicImportSettled()
      if (phase === 'connected') h.ws.onopen()
      const ws = h.ws
      const refs = h.createdRefs.map((ref) => ref.current)
      dashboardEngines.value = [...dashboardEngines.value.slice(1), codex]
      h.refs = h.states = h.effectIndex = 0
      h.refOverrides = Object.fromEntries(refs.map((value, index) => [index, value]))
      h.stateOverrides = { 4: selection }
      // Replay the selection effect only; xterm and the socket remain mounted.
      for (let index = 0; index < 20; index++) if (index !== 1) h.delayedEffects.add(index)
      const refreshed = Terminal()
      expect(button(refreshed, codex.displayName).props['aria-pressed']).toBe(true)
      if (ws) expect(ws.close).not.toHaveBeenCalled()
      await vi.dynamicImportSettled()
      expect(h.ws.url).toContain('engine=codex')
    },
  )

  it('honors the rendered engine before its selection effect runs', async () => {
    // A render after inventory arrival still has the preceding null ref.
    dashboardEngines.value = dashboardEngines.value.filter((entry) => entry.id === 'codex')
    h.refOverrides = { 7: null }
    h.delayedEffects.add(1)
    const tree = Terminal()
    button(tree, 'Usage').props.onClick()
    expect(h.ws).toBeNull()
    await vi.dynamicImportSettled()
    expect(h.ws?.url).toContain('engine=codex&command=usage')
    const launched = h.ws
    h.pendingEffects.splice(0).forEach((effect) => effect())
    expect(launched.close).not.toHaveBeenCalled()
    expect(h.setters[8]!.mock.calls.at(-1)![0]).toContain('/status')
  })

  it.each(['early', 'connecting', 'connected'])(
    'coalesces identical launches while %s and permits explicit Reconnect',
    async (state) => {
      dashboardEngines.value = dashboardEngines.value.filter((entry) => entry.id === 'codex')
      h.stateOverrides = { 0: 'error' }
      const tree = Terminal()
      const command = h.window.listeners.get('terminal:command')!
      button(tree, 'Usage').props.onClick()
      if (state !== 'early') await vi.dynamicImportSettled()
      if (state === 'connected') h.ws.onopen()
      const first = h.ws
      button(tree, 'Usage').props.onClick()
      command({ detail: { command: 'usage' } })
      if (first) {
        expect(h.ws).toBe(first)
        expect(first.close).not.toHaveBeenCalled()
      }
      await vi.dynamicImportSettled()
      const active = h.ws
      expect(active.url).toContain('command=usage')
      expect(h.setters[8]!.mock.calls.at(-1)![0]).toContain('/status')
      button(tree, 'Reconnect').props.onClick()
      expect(h.ws).not.toBe(active)
      expect(active.close).toHaveBeenCalledTimes(1)
    },
  )

  it('retains the latest early launch and its usage hint across Reconnect', async () => {
    dashboardEngines.value = dashboardEngines.value.filter((entry) => entry.id === 'codex')
    h.stateOverrides = { 0: 'error' }
    // Intentionally exercise the buttons before the asynchronous xterm imports.
    const tree = Terminal()
    h.window.listeners.get('terminal:command')!({ detail: { command: 'interactive' } })
    button(tree, 'Usage').props.onClick()
    button(tree, 'Reconnect').props.onClick()
    expect(h.ws).toBeNull()
    expect(h.setters[0]!.mock.calls.flat()).not.toContain('connecting')
    await vi.dynamicImportSettled()
    expect(h.ws.url).toContain('engine=codex&command=usage')
    const hint = h.setters[8]!.mock.calls.at(-1)![0]
    expect(hint).toContain('/status')
    h.ws.onmessage({ data: JSON.stringify({ type: 'exit', code: 0 }) })
    const old = h.ws
    button(tree, 'Reconnect').props.onClick()
    expect(h.ws).not.toBe(old)
    expect(h.setters[8]!.mock.calls.at(-1)![0]).toBe(hint)
  })

  it('leaves connecting while a replacement waits for the xterm parser', async () => {
    Terminal()
    const command = h.window.listeners.get('terminal:command')!
    command({ detail: { command: 'first' } })
    await vi.dynamicImportSettled()
    const old = h.ws
    expect(h.setters[0]!.mock.calls.at(-1)![0]).toBe('connecting')
    let barrier: (() => void) | undefined
    h.term.write.mockImplementation((_text: string, callback?: () => void) => {
      barrier = callback
    })
    command({ detail: { command: 'second' } })
    expect(old.close).toHaveBeenCalled()
    expect(h.setters[0]!.mock.calls.at(-1)![0]).toBe('idle')
    expect(h.ws).toBe(old)
    barrier!()
    expect(h.ws).not.toBe(old)
    expect(h.setters[0]!.mock.calls.at(-1)![0]).toBe('connecting')
  })

  it.each([7, 31, 109, 997])('preserves launch and accepted output through interleavings (seed %i)', async (seed) => {
    dashboardEngines.value = dashboardEngines.value.filter((entry) => entry.id === 'codex')
    h.stateOverrides = { 0: 'error' }
    const tree = Terminal()
    const command = h.window.listeners.get('terminal:command')!
    const usage = () => button(tree, 'Usage').props.onClick()
    const reconnect = () => button(tree, 'Reconnect').props.onClick()
    let random = seed
    const next = () => (random = (Math.imul(random, 1664525) + 1013904223) >>> 0) / 2 ** 32
    let ready = false
    let active = false
    let desired = 'usage'
    let notice: string | null = null
    const accepted: string[] = []
    usage()
    expect(h.ws).toBeNull()
    const readiness = 5 + Math.floor(next() * 15)
    for (let i = 0; i < 100; i++) {
      if (i === readiness) {
        await vi.dynamicImportSettled()
        ready = true
        active = true
        notice = desired === 'usage' ? h.setters[8]!.mock.calls.at(-1)![0] : null
      }
      const action = Math.floor(next() * 7)
      if (action === 0) {
        usage()
        desired = 'usage'
        if (ready) notice = h.setters[8]!.mock.calls.at(-1)![0]
        active = ready
      } else if (action === 1) {
        command({ detail: { command: 'interactive' } })
        desired = 'interactive'
        notice = null
        active = ready
      } else if (action === 2) {
        reconnect()
        active = ready
      } else if (active) {
        if (action === 3) {
          const data = `accepted-${seed}-${i}`
          accepted.push(data)
          h.ws.onmessage({ data: JSON.stringify({ type: 'output', data }) })
        } else if (action === 4) {
          h.ws.onmessage({ data: '{bad' })
          active = false
        } else if (action === 5) {
          h.ws.onmessage({ data: JSON.stringify({ type: 'exit', code: 0 }) })
          active = false
        } else {
          h.ws.onclose()
          active = false
        }
      }
      if (!ready) {
        expect(h.ws).toBeNull()
        expect(h.setters[0]!.mock.calls.flat()).not.toContain('connecting')
      } else {
        if (active) expect(h.ws.url).toContain(`command=${desired}`)
        const actual = h.setters[8]!.mock.calls.at(-1)![0]
        if (desired === 'usage') expect(actual).toContain('/status')
        else expect(actual).toBeNull()
        if (notice !== null) expect(actual).toBe(notice)
      }
    }
    vi.advanceTimersByTime(5)
    const writes = h.term.write.mock.calls.map(([text]: [string]) => text).join('')
    expect(accepted.length).toBeGreaterThan(0)
    for (const data of accepted) expect(writes).toContain(data)
  })

  it('drains accepted output before replacement and revokes later frames', async () => {
    await mount()
    const command = h.window.listeners.get('terminal:command')!
    command({ detail: { command: 'first' } })
    const old = h.ws
    old.onmessage({ data: JSON.stringify({ type: 'output', data: 'old-tail' }) })
    command({ detail: { command: 'second' } })
    const resetOrder = h.term.reset.mock.invocationCallOrder.at(-1)!
    const tailIndex = h.term.write.mock.calls.findIndex(([text]: [string]) => text === 'old-tail')
    expect(tailIndex).toBeGreaterThanOrEqual(0)
    expect(h.term.write.mock.invocationCallOrder[tailIndex]).toBeLessThan(resetOrder)
    old.onmessage({ data: JSON.stringify({ type: 'output', data: 'stale' }) })
    vi.advanceTimersByTime(5)
    expect(h.term.write.mock.calls.some(([text]: [string]) => text.includes('stale'))).toBe(false)
  })

  it('drains output before exit and stops the refresh timer', async () => {
    await mount()
    h.window.listeners.get('terminal:command')!({ detail: { command: 'first' } })
    const ws = h.ws
    ws.onmessage({ data: JSON.stringify({ type: 'output', data: 'last-output' }) })
    ws.onmessage({ data: JSON.stringify({ type: 'exit', code: 3 }) })
    vi.advanceTimersByTime(1100)
    const writes = h.term.write.mock.calls.map(([text]: [string]) => text).filter(Boolean)
    expect(writes[0]).toBe('last-output')
    expect(writes[1]).toContain('Process exited with code 3')
    // The toolbar states it too: "running" while connected, then the exit code.
    expect(h.setters[1]!.mock.calls.at(-1)?.[0]).toBe('Exited with code 3')
    expect(ws.send).not.toHaveBeenCalled()
  })

  it('asks for a redraw when the page is shown again and for nothing while idle', async () => {
    const listeners = new Map<string, () => void>()
    const page = {
      visibilityState: 'visible',
      addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name),
    }
    vi.stubGlobal('document', page)
    await mount()
    h.window.listeners.get('terminal:command')!({ detail: { command: 'first' } })
    const ws = h.ws
    ws.send.mockClear()

    vi.advanceTimersByTime(60_000)
    expect(ws.send).not.toHaveBeenCalled()

    page.visibilityState = 'hidden'
    listeners.get('visibilitychange')!()
    expect(ws.send).not.toHaveBeenCalled()
    page.visibilityState = 'visible'
    listeners.get('visibilitychange')!()
    expect(ws.send.mock.calls).toEqual([[JSON.stringify({ type: 'refresh' })]])

    ws.onmessage({ data: JSON.stringify({ type: 'exit', code: 0 }) })
    vi.advanceTimersByTime(100)
    expect(listeners.has('visibilitychange')).toBe(false)
  })

  it('waits for the xterm parser queue before resetting and opening the next socket', async () => {
    await mount()
    const command = h.window.listeners.get('terminal:command')!
    command({ detail: { command: 'first' } })
    const old = h.ws
    let barrier: (() => void) | undefined
    h.term.write.mockImplementation((_text: string, callback?: () => void) => {
      barrier = callback
    })
    command({ detail: { command: 'second' } })
    expect(h.ws).toBe(old)
    expect(barrier).toBeTypeOf('function')
    barrier!()
    expect(h.ws).not.toBe(old)
  })

  it('keeps console-owned Exit enabled while connecting, busy and missing a CLI, and closes the socket', async () => {
    dashboardEngines.value = dashboardEngines.value.map((entry) => ({
      ...entry,
      cli: { ...entry.cli, available: false },
    }))
    h.stateOverrides = { 0: 'connecting', 6: true }
    const tree = await mount()
    const buttons: any[] = []
    const visit = (node: any) => {
      if (!node || typeof node !== 'object') return
      if (node.type === 'button' && node.props.title) buttons.push(node)
      const children = node.props?.children
      for (const child of [children].flat(Infinity)) visit(child)
    }
    visit(tree)
    const exit = buttons.find((button) => button.props.title === 'Exit')
    expect(exit.props.disabled).toBe(false)
    expect(buttons.filter((button) => button !== exit).every((button) => button.props.disabled)).toBe(true)
    h.window.listeners.get('terminal:command')!({ detail: { engine: 'claude', command: 'interactive' } })
    expect(h.ws.url).toContain('/ws/terminal?engine=claude&command=interactive')
    exit.props.onClick()
    expect(h.ws.close).toHaveBeenCalledOnce()
  })
  it('opens the plain server shell from its own group, with no engine command', async () => {
    const tree = await mount()
    let shell: any
    const visit = (node: any) => {
      if (!node || typeof node !== 'object') return
      if (node.type === ShellGroup) shell = node
      for (const child of [node.props?.children].flat(Infinity)) visit(child)
    }
    visit(tree)
    expect(shell.props.disabled).toBe(false)
    shell.props.onOpen()
    expect(h.ws.url).toContain('/ws/terminal?engine=&command=shell')
  })
  it('shows only terminal-owned history, including a normal-buffer CLI repainting with mouse reporting', async () => {
    await mount()
    h.term.buffer.active.baseY = 25
    h.parsed!()
    expect(h.container.dataset).toMatchObject({ terminalScreen: 'normal', terminalHistory: 'true' })
    h.term.modes.mouseTrackingMode = 'any'
    h.parsed!()
    expect(h.container.dataset.terminalHistory).toBe('false')
    h.term.buffer.active.type = 'alternate'
    h.parsed!()
    expect(h.container.dataset).toMatchObject({ terminalScreen: 'alternate', terminalHistory: 'false' })
    h.term.buffer.active.type = 'normal'
    h.term.modes.mouseTrackingMode = 'none'
    h.parsed!()
    expect(h.container.dataset.terminalHistory).toBe('true')
  })

  it('uses the same clipboard for OSC 52 and one selection color', async () => {
    await mount()
    await h.osc52.writeText('c', 'CLI копирует exact text')
    expect(h.clipboard.writeText).toHaveBeenCalledExactlyOnceWith('CLI копирует exact text')
    expect(h.osc52.readText('c')).toBe('')
    expect(h.options.theme.selectionInactiveBackground).toBe(h.options.theme.selectionBackground)
  })

  it('selects an ordinary alternate-screen drag before the CLI can receive it', async () => {
    await mount()
    vi.stubGlobal(
      'MouseEvent',
      class {
        constructor(
          public type: string,
          init: MouseEventInit,
        ) {
          Object.assign(this, init)
        }
      },
    )
    h.term.modes.mouseTrackingMode = 'any'
    h.term.buffer.active.type = 'alternate'
    const target = { isConnected: true, closest: () => ({}), dispatchEvent: vi.fn() }
    h.container.listeners.get('mousedown')!(
      event({ target, button: 0, buttons: 1, detail: 1, clientX: 12, clientY: 24 }),
    )
    expect(target.dispatchEvent.mock.calls[0][0]).toMatchObject({ type: 'mousedown', shiftKey: true })
    h.document.listeners.get('mousemove')!(event({ buttons: 1, clientX: 100, clientY: 24 }))
    h.term.selection = 'drag-selected CLI text'
    h.document.listeners.get('mouseup')!(event({ button: 0, buttons: 0 }))
    expect(target.dispatchEvent).toHaveBeenCalledOnce()
    h.container.listeners.get('contextmenu')!(event({ clientX: 10, clientY: 20 }))
    const copy = h.document.body.children[0].children[0]
    expect(copy.disabled).toBe(false)
    copy.onclick!()
    expect(h.clipboard.writeText).toHaveBeenCalledExactlyOnceWith('drag-selected CLI text')
  })
  it.each(['c', '\u0441'])(
    'installs the bounded console, pastes once and copies native Ctrl+C in layout %s',
    async (key) => {
      await mount()
      expect(h.options).toMatchObject({ scrollback: 5000, overviewRuler: { width: 8 }, allowProposedApi: true })
      h.window.listeners.get('terminal:command')!({ detail: { command: 'echo synthetic' } })
      h.container.listeners.get('paste')!(event({ clipboardData: { getData: () => 'native' } }))
      expect(h.ws.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: 'input', data: 'native', user: true }))
      h.term.selection = 'selection'
      expect(h.term.key(event({ type: 'keydown', ctrlKey: true, code: '', key, keyCode: 67 }))).toBe(false)
      expect(h.clipboard.writeText).toHaveBeenCalledWith('selection')
      expect(h.term.key(event({ type: 'keydown', ctrlKey: true, code: '', key, keyCode: 67 }))).toBe(true)
    },
  )

  it("marks the user's keys and pastes, not xterm's replies, and shows a server notice above the terminal", async () => {
    await mount()
    h.window.listeners.get('terminal:command')!({ detail: { command: 'usage' } })
    // xterm answers the CLI's device-attributes query by itself.
    h.term.input('\x1b[?1;2c')
    h.term.keyPressed()
    h.term.input('x')
    await Promise.resolve()
    h.term.input('\x1b[I')
    expect(h.ws.send.mock.calls.map(([raw]: [string]) => JSON.parse(raw))).toEqual([
      { type: 'input', data: '\x1b[?1;2c' },
      { type: 'input', data: 'x', user: true },
      { type: 'input', data: '\x1b[I' },
    ])
    h.ws.onmessage({ data: JSON.stringify({ type: 'notice', data: 'Type /usage' }) })
    expect(h.setters[8]).toHaveBeenCalledWith('Type /usage')
  })

  it('opens the same three-action menu and cleans it, subscriptions and resize timer on unmount', async () => {
    await mount()
    const secondary = event({ button: 2 })
    h.container.listeners.get('mousedown')!(secondary)
    expect(secondary.stopImmediatePropagation).toHaveBeenCalledOnce()
    h.container.listeners.get('contextmenu')!(event({ clientX: 10, clientY: 20 }))
    expect(h.document.body.children[0].className).toBe('terminal-context-menu')
    expect(h.document.body.children[0].children).toHaveLength(3)
    h.resize!()
    h.effects.splice(0).forEach((cleanup) => cleanup())
    expect(h.document.body.children).toHaveLength(0)
    expect(h.container.listeners.size).toBe(0)
    expect(h.document.listeners.size).toBe(0)
    expect(h.disposeSubscription).toHaveBeenCalledTimes(4)
    expect(h.disconnect).toHaveBeenCalledOnce()
    expect(h.term.dispose).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not initialize a console if unmounted during dynamic imports', async () => {
    Terminal()
    h.effects.splice(0).forEach((cleanup) => cleanup())
    await vi.dynamicImportSettled()
    expect(h.term).toBeNull()
    expect(h.container.listeners.size).toBe(0)
  })
})
