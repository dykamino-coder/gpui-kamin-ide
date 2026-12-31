import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({
  hostRead: vi.fn(),
  paste: vi.fn(),
  effects: [] as Array<() => void>,
  ref: 0,
  shown: false,
  serialize: vi.fn(() => 'screen'),
  terminals: [] as any[],
  writes: vi.fn(),
  written: [] as string[],
  resized: [] as Array<[number, number]>,
  container: {
    dataset: {},
    classList: { add: () => {}, remove: () => {} },
    ownerDocument: {
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    querySelector: () => null,
    addEventListener: (name: string, fn: EventListener) => { if (name === 'paste') h.paste = vi.fn(fn) },
    removeEventListener: () => {},
  },
}))
vi.mock('preact/hooks', () => ({
  useRef: () => ({ current: h.ref++ % 3 === 0 ? h.container : null }),
  useState: () => [false, (on: boolean) => { h.shown = on }],
  useEffect: (fn: () => (() => void) | undefined) => {
    const end = fn()
    if (end) h.effects.push(end)
  },
}))
vi.mock('@bridge/storage', () => ({
  storage: { getItem: () => null, setItem: h.writes, removeItem: () => {} },
}))
vi.mock('./useBridge', () => ({
  useBridge: () => ({ readClipboard: h.hostRead, resize: (_tab: string, cols: number, rows: number) => h.resized.push([cols, rows]), sendInput: () => {} }),
}))
vi.mock('../theme/terminal-theme', () => ({ buildTerminalTheme: () => ({}) }))
vi.mock('../theme/apply-theme', () => ({
  resolvedTheme: { value: 'dark' },
  themeNonce: { value: 0 },
}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    callbacks = new Set<() => void>()
    cols = 80
    rows = 24
    options = {}
    modes = { mouseTrackingMode: 'none' }
    buffer = {
      onBufferChange: () => ({ dispose: () => {} }),
      active: {
        length: 1,
        viewportY: 0,
        baseY: 0,
        getLine: () => ({ translateToString: () => 'screen' }),
      },
    }
    constructor() {
      h.terminals.push(this)
    }
    keyHandler?: (event: KeyboardEvent) => boolean
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.keyHandler = handler
    }
    attachCustomWheelEventHandler() {}
    onData() {}
    onResize() {
      return { dispose: () => {} }
    }
    onScroll() {
      return { dispose: () => {} }
    }
    onRender() {}
    dispose() {}
    onWriteParsed(callback: () => void) {
      this.callbacks.add(callback)
      return { dispose: () => this.callbacks.delete(callback) }
    }
    write(data?: string, done?: () => void) {
      if (typeof data === 'string') h.written.push(data)
      for (const callback of [...this.callbacks]) callback()
      done?.()
    }
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss() {}
    dispose() {}
  },
}))
vi.mock('@xterm/addon-canvas', () => ({ CanvasAddon: class {} }))
vi.mock('@xterm/addon-serialize', () => ({
  SerializeAddon: class {
    serialize = h.serialize
    dispose() {}
  },
}))
vi.mock('@xterm/addon-clipboard', () => ({ ClipboardAddon: class {} }))
vi.mock('../lib/webview-api', async (original) => ({ ...await original<object>(), isBrowserHost: () => true }))
import { useTerminal } from './useTerminal'
import { terminalSnapshots } from '../signals/terminal-snapshots'
import {
  terminalRegistry,
  resetConsoleForReconnect,
} from '../signals/terminal-registry'
import { activeTabId } from '../signals/tabs'
import { tabPromptReady } from '../signals/connection'
import { localQueue } from '../signals/queue'
beforeEach(() => {
  vi.useFakeTimers()
  h.ref = 0
  h.serialize.mockClear()
  h.writes.mockClear()
  h.written = []
  h.resized = []
  h.terminals = []
  vi.stubGlobal('document', { documentElement: {} })
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }))
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => {
  activeTabId.value = null
  tabPromptReady.value = new Map()
  localQueue.value = new Map()
  for (const end of h.effects.splice(0)) end()
  for (const id of terminalRegistry.keys()) terminalSnapshots.close(id)
  terminalRegistry.clear()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
describe('the first screen of a console', () => {
  const draws = () => h.terminals[0].write('x')
  it('is shown when it rests, not between two widths', () => {
    useTerminal('new')
    draws()
    vi.advanceTimersByTime(150)
    draws()
    vi.advanceTimersByTime(150)
    expect(h.shown).toBe(false)
    vi.advanceTimersByTime(50)
    expect(h.shown).toBe(true)
  })
  it('does not wait for a CLI that never stops writing', () => {
    useTerminal('busy')
    for (let i = 0; i < 7; i++) { draws(); vi.advanceTimersByTime(100) }
    expect(h.shown).toBe(true)
  })
  it('of a log is shown at once', () => {
    useTerminal('log', false, true)
    draws()
    expect(h.shown).toBe(true)
  })
})
describe('INC-2026-0010 terminal snapshot integration', () => {
  it.each(['normal', 'alternate'])(
    'forwards native Escape in the %s console while a navigation receipt is pending',
    (type) => {
      useTerminal('navigation')
      activeTabId.value = 'navigation'
      tabPromptReady.value = new Map([['navigation', false]])
      localQueue.value = new Map([
        ['navigation', [{ id: 'rewind', content: '/rewind' } as any]],
      ])
      h.terminals[0].buffer.active.type = type
      expect(
        h.terminals[0].keyHandler({
          type: 'keydown',
          key: 'Escape',
          code: 'Escape',
          ctrlKey: false,
          altKey: false,
          metaKey: false,
          shiftKey: false,
        }),
      ).toBe(true)
    },
  )
  it('does not serialize unchanged terminals or send their multi-tab map', () => {
    for (let i = 0; i < 10; i++) useTerminal(`tab-${i}`)
    vi.advanceTimersByTime(30_000)
    expect(h.serialize).not.toHaveBeenCalled()
    expect(h.writes).not.toHaveBeenCalled()
  })
  it('checkpoints only dirty terminals and stops after a clean tick', () => {
    useTerminal('dirty')
    useTerminal('idle')
    h.terminals[0].write('output')
    vi.advanceTimersByTime(10_000)
    expect(h.serialize).toHaveBeenCalledTimes(1)
    expect(terminalSnapshots.get('dirty')).toBe('screen')
    vi.advanceTimersByTime(20_000)
    expect(h.serialize).toHaveBeenCalledTimes(1)
    expect(h.writes).not.toHaveBeenCalled()
  })
  it('does not resurrect a closed or reconnect-reset snapshot during cleanup', () => {
    useTerminal('closed')
    h.terminals[0].write('output')
    terminalSnapshots.close('closed')
    for (const end of h.effects.splice(0)) end()
    expect(h.serialize).not.toHaveBeenCalled()
    expect(terminalSnapshots.get('closed')).toBeUndefined()
    useTerminal('reset')
    h.terminals[1].write('output')
    resetConsoleForReconnect('reset')
    h.terminals[1].write('late old output')
    for (const end of h.effects.splice(0)) end()
    expect(terminalSnapshots.get('reset')).toBeUndefined()
    expect(h.serialize).not.toHaveBeenCalled()
  })
})

describe('W12 console mounted again', () => {
  it('draws the output that waited while it had no live terminal, over its snapshot', async () => {
    const { holdColdOutput } = await import('../signals/terminal-cold')
    const writer = terminalSnapshots.attach('warmed', () => 'old screen')
    writer.markDirty()
    writer.detach()
    holdColdOutput('warmed', 'while hidden')
    useTerminal('warmed')
    vi.advanceTimersByTime(200)
    expect(h.written).toEqual(['old screen', 'while hidden'])
  })

  it('after too much output it shows no stale screen, says so and asks the CLI to redraw', async () => {
    const { holdColdOutput, COLD_OUTPUT_LIMIT } = await import('../signals/terminal-cold')
    const writer = terminalSnapshots.attach('flooded', () => 'old screen')
    writer.markDirty()
    writer.detach()
    holdColdOutput('flooded', 'x'.repeat(COLD_OUTPUT_LIMIT + 1))
    useTerminal('flooded')
    vi.advanceTimersByTime(200)
    expect(h.written.join('')).not.toContain('old screen')
    expect(h.written.join('')).toContain('redraw')
    expect(h.resized).toEqual([[80, 24], [79, 24], [80, 24]])
  })
})
it('uses the browser reader from the console gesture before a host round trip', () => {
  const readText = vi.fn(async () => '')
  vi.stubGlobal('navigator', { clipboard: { readText } })
  useTerminal('browser')
  h.paste({ preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() })
  expect(readText).toHaveBeenCalledOnce()
  expect(h.hostRead).not.toHaveBeenCalled()
})
