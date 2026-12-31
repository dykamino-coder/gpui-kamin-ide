import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { browser, createPage, stubBrowser } from '../../../test-fixtures/console.test-support'

vi.mock('@xterm/xterm', async () => (await import('../../../test-fixtures/console.test-support')).xterm)
vi.mock('@xterm/addon-fit', async () => (await import('../../../test-fixtures/console.test-support')).fitAddon)
vi.mock(
  '@xterm/addon-clipboard',
  async () => (await import('../../../test-fixtures/console.test-support')).clipboardAddon,
)
import { openConsoleView } from './console-view'

let page: ReturnType<typeof createPage>
let input: ReturnType<typeof vi.fn>
let closed: AbortController

const open = () => openConsoleView(page.container as never, { input, resized: vi.fn() } as never, closed.signal)
const event = (fields = {}) => ({
  preventDefault: vi.fn(),
  stopImmediatePropagation: vi.fn(),
  stopPropagation: vi.fn(),
  ...fields,
})
const on = (name: string, fields = {}) => page.container.listeners.get(name)!(event(fields))

beforeEach(() => {
  vi.useFakeTimers()
  stubBrowser()
  page = createPage()
  input = vi.fn()
  closed = new AbortController()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shows only terminal-owned history, including a normal-buffer CLI repainting with mouse reporting', async () => {
  await open()
  const { term } = browser
  term.buffer.active.baseY = 25
  browser.parsed()
  expect(page.container.dataset).toMatchObject({ terminalScreen: 'normal', terminalHistory: 'true' })
  term.modes.mouseTrackingMode = 'any'
  browser.parsed()
  expect(page.container.dataset.terminalHistory).toBe('false')
  term.buffer.active.type = 'alternate'
  browser.parsed()
  expect(page.container.dataset).toMatchObject({ terminalScreen: 'alternate', terminalHistory: 'false' })
  term.buffer.active.type = 'normal'
  term.modes.mouseTrackingMode = 'none'
  browser.parsed()
  expect(page.container.dataset.terminalHistory).toBe('true')
})

it('uses the same clipboard for OSC 52 and one selection color', async () => {
  await open()
  await browser.osc52.writeText('c', 'CLI копирует exact text')
  expect(page.clipboard.writeText).toHaveBeenCalledExactlyOnceWith('CLI копирует exact text')
  expect(browser.osc52.readText('c')).toBe('')
  const { theme } = browser.options
  expect(theme.selectionInactiveBackground).toBe(theme.selectionBackground)
})

it('selects an ordinary alternate-screen drag before the CLI can receive it', async () => {
  await open()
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
  browser.term.modes.mouseTrackingMode = 'any'
  browser.term.buffer.active.type = 'alternate'
  const target = { isConnected: true, closest: () => ({}), dispatchEvent: vi.fn() }
  on('mousedown', { target, button: 0, buttons: 1, detail: 1, clientX: 12, clientY: 24 })
  expect(target.dispatchEvent.mock.calls[0]![0]).toMatchObject({ type: 'mousedown', shiftKey: true })
  page.page.listeners.get('mousemove')!(event({ buttons: 1, clientX: 100, clientY: 24 }))
  browser.term.selection = 'drag-selected CLI text'
  page.page.listeners.get('mouseup')!(event({ button: 0, buttons: 0 }))
  expect(target.dispatchEvent).toHaveBeenCalledOnce()
  on('contextmenu', { clientX: 10, clientY: 20 })
  const copy = page.page.body.children[0]!.children[0]!
  expect(copy.disabled).toBe(false)
  copy.onclick!()
  expect(page.clipboard.writeText).toHaveBeenCalledExactlyOnceWith('drag-selected CLI text')
})

it.each(['c', '\u0441'])('is a bounded console that pastes once and copies native Ctrl+C in layout %s', async (key) => {
  await open()
  expect(browser.options).toMatchObject({ scrollback: 5000, overviewRuler: { width: 8 }, allowProposedApi: true })
  on('paste', { clipboardData: { getData: () => 'native' } })
  expect(input).toHaveBeenCalledExactlyOnceWith('native', true)
  browser.term.selection = 'selection'
  const copy = () => browser.term.key(event({ type: 'keydown', ctrlKey: true, code: '', key, keyCode: 67 }))
  expect(copy()).toBe(false)
  expect(page.clipboard.writeText).toHaveBeenCalledWith('selection')
  expect(copy()).toBe(true)
})

it("marks the user's keys and composed text, not xterm's replies", async () => {
  await open()
  const { term } = browser
  // xterm answers the CLI's device-attributes query by itself.
  term.input('\x1b[?1;2c')
  term.keyPressed()
  term.input('x')
  await Promise.resolve()
  term.input('\x1b[I')
  on('compositionend')
  vi.advanceTimersByTime(10)
  term.input('я')
  vi.advanceTimersByTime(50)
  term.input('\x1b[O')
  expect(input.mock.calls).toEqual([
    ['\x1b[?1;2c', false],
    ['x', true],
    ['\x1b[I', false],
    ['я', true],
    ['\x1b[O', false],
  ])
})

it('opens the same three-action menu and cleans it, subscriptions and the resize timer when closed', async () => {
  const view = await open()
  const secondary = event({ button: 2 })
  page.container.listeners.get('mousedown')!(secondary)
  expect(secondary.stopImmediatePropagation).toHaveBeenCalledOnce()
  on('contextmenu', { clientX: 10, clientY: 20 })
  expect(page.page.body.children[0]!.className).toBe('terminal-context-menu')
  expect(page.page.body.children[0]!.children).toHaveLength(3)
  browser.resize()
  view!.dispose()
  expect(page.page.body.children).toHaveLength(0)
  expect(page.container.listeners.size).toBe(0)
  expect(page.page.listeners.size).toBe(0)
  expect(browser.unsubscribed).toHaveBeenCalledTimes(4)
  expect(browser.unobserved).toHaveBeenCalledOnce()
  expect(browser.term.dispose).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('opens no terminal for a page that left while xterm was loading', async () => {
  const opening = open()
  closed.abort()
  expect(await opening).toBeUndefined()
  expect(browser.term).toBeNull()
  expect(page.container.listeners.size).toBe(0)
})

it('repaints the open screen with the page and stops watching when disposed', async () => {
  let update!: () => void
  const observe = vi.fn()
  const disconnect = vi.fn()
  const root = {}
  Object.assign(page.page, { documentElement: root })
  const colors = new Map([
    ['--bg-terminal', 'paper'],
    ['--text-primary', 'ink'],
    ['--accent-blue', 'blue'],
    ['--bg-active', 'selected'],
  ])
  Object.assign(page.page.defaultView, {
    getComputedStyle: () => ({ getPropertyValue: (name: string) => colors.get(name) ?? '' }),
    MutationObserver: class {
      constructor(apply: () => void) {
        update = apply
      }
      observe = observe
      disconnect = disconnect
    },
  })
  const view = await open()
  const term = browser.term
  term.options = browser.options
  expect(term.options.theme).toMatchObject({
    background: 'paper',
    foreground: 'ink',
    cursor: 'blue',
    selectionBackground: 'selected',
    selectionInactiveBackground: 'selected',
  })
  expect(observe).toHaveBeenCalledWith(root, { attributes: true, attributeFilter: ['data-theme'] })
  colors.set('--bg-terminal', 'night')
  colors.set('--text-primary', 'moon')
  update()
  expect(term.options.theme).toMatchObject({ background: 'night', foreground: 'moon' })
  expect(term.reset).not.toHaveBeenCalled()
  view?.dispose()
  expect(disconnect).toHaveBeenCalledOnce()
})
