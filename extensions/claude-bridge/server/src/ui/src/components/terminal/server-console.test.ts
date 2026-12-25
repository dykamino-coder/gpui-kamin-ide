import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { browser, createPage, receive, stubBrowser } from '../../../test-fixtures/console.test-support'

vi.mock('@xterm/xterm', async () => (await import('../../../test-fixtures/console.test-support')).xterm)
vi.mock('@xterm/addon-fit', async () => (await import('../../../test-fixtures/console.test-support')).fitAddon)
vi.mock(
  '@xterm/addon-clipboard',
  async () => (await import('../../../test-fixtures/console.test-support')).clipboardAddon,
)
import { ServerConsole, type ConsoleLaunch } from './server-console'

let terminal: ServerConsole
let page: ReturnType<typeof createPage>
let detach: () => void

const state = () => terminal.state.value
const run = (command: string, notice: string | null = null, engine: ConsoleLaunch['engine'] = 'codex') =>
  terminal.launch({ command, engine, notice })
/** xterm holds its parser queue back until the returned function is called. */
function holdParser(): () => void {
  let drained: (() => void) | undefined
  browser.term.write.mockImplementation((_text: string, done?: () => void) => {
    drained = done
  })
  return () => drained!()
}

beforeEach(() => {
  vi.useFakeTimers()
  stubBrowser()
  page = createPage()
  terminal = new ServerConsole()
  detach = terminal.attach(page.container as never)
})
afterEach(() => {
  detach()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each(['early', 'connecting', 'connected'])(
  'coalesces identical launches while %s, not a reconnect',
  async (phase) => {
    run('usage', 'Type /status')
    if (phase !== 'early') await vi.dynamicImportSettled()
    if (phase === 'connected') browser.ws.onopen()
    const first = browser.ws
    run('usage')
    if (first) {
      expect(browser.ws).toBe(first)
      expect(first.close).not.toHaveBeenCalled()
    }
    await vi.dynamicImportSettled()
    const active = browser.ws
    expect(active.url).toBe('ws://localhost:9999/ws/terminal?engine=codex&command=usage')
    expect(state().notice).toBe('Type /status')
    terminal.reconnect()
    expect(browser.ws).not.toBe(active)
    expect(active.close).toHaveBeenCalledOnce()
  },
)

it('keeps the latest early launch and its notice, also across a reconnect', async () => {
  run('interactive')
  run('usage', 'Type /status')
  terminal.reconnect()
  expect(browser.ws).toBeNull()
  expect(state().status).toBe('idle')
  await vi.dynamicImportSettled()
  expect(browser.ws.url).toContain('command=usage')
  receive({ type: 'exit', code: 0 })
  const old = browser.ws
  terminal.reconnect()
  expect(browser.ws).not.toBe(old)
  expect(state().notice).toBe('Type /status')
})

it('waits for the xterm parser queue before resetting and opening the next socket', async () => {
  await vi.dynamicImportSettled()
  run('first')
  const old = browser.ws
  expect(state().status).toBe('connecting')
  const drain = holdParser()
  run('second')
  expect(old.close).toHaveBeenCalled()
  expect(state().status).toBe('idle')
  expect(browser.ws).toBe(old)
  drain()
  expect(browser.ws.url).toContain('command=second')
  expect(state().status).toBe('connecting')
})

it('takes the keyboard when it runs something, not when it is only shown or emptied', async () => {
  await vi.dynamicImportSettled()
  expect(browser.term.focus).not.toHaveBeenCalled()
  run('first')
  expect(browser.term.focus).toHaveBeenCalledOnce()
  terminal.exit()
  expect(browser.term.focus).toHaveBeenCalledOnce()
})

it('an exit during that wait cancels the launch', async () => {
  await vi.dynamicImportSettled()
  const drain = holdParser()
  run('first')
  terminal.exit()
  drain()
  expect(browser.ws).toBeNull()
  expect(state().status).toBe('idle')
})

it.each([7, 31, 109, 997])('preserves launch and accepted output through interleavings (seed %i)', async (seed) => {
  let random = seed
  const next = () => (random = (Math.imul(random, 1664525) + 1013904223) >>> 0) / 2 ** 32
  const readiness = 5 + Math.floor(next() * 15)
  const accepted: string[] = []
  let [ready, active, desired] = [false, false, 'usage']
  const ask = (command: string) => {
    run(command, command === 'usage' ? 'Type /status' : null)
    desired = command
    active = ready
  }
  ask('usage')
  for (let i = 0; i < 100; i++) {
    if (i === readiness) {
      await vi.dynamicImportSettled()
      ready = active = true
    }
    const action = Math.floor(next() * 7)
    if (action === 0) ask('usage')
    else if (action === 1) ask('interactive')
    else if (action === 2) {
      terminal.reconnect()
      active = ready
    } else if (active && action === 3) {
      accepted.push(`accepted-${seed}-${i}`)
      receive({ type: 'output', data: accepted.at(-1) })
    } else if (active) {
      if (action === 4) browser.ws.onmessage({ data: '{bad' })
      else if (action === 5) receive({ type: 'exit', code: 0 })
      else browser.ws.onclose()
      active = false
    }
    if (!ready) {
      expect(browser.ws).toBeNull()
      expect(state().status).toBe('idle')
      continue
    }
    if (active) expect(browser.ws.url).toContain(`command=${desired}`)
    expect(state().notice).toBe(desired === 'usage' ? 'Type /status' : null)
    expect(['connecting', 'connected'].includes(state().status)).toBe(active)
  }
  vi.advanceTimersByTime(5)
  const writes = browser.term.write.mock.calls.map(([text]: [string]) => text).join('')
  expect(accepted.length).toBeGreaterThan(0)
  for (const data of accepted) expect(writes).toContain(data)
})

it('draws accepted output before a replacement and none that comes later', async () => {
  await vi.dynamicImportSettled()
  run('first')
  const old = browser.ws
  receive({ type: 'output', data: 'old-tail' })
  run('second')
  const { calls, invocationCallOrder } = browser.term.write.mock
  const tail = calls.findIndex(([text]: [string]) => text === 'old-tail')
  expect(tail).toBeGreaterThanOrEqual(0)
  expect(invocationCallOrder[tail]).toBeLessThan(browser.term.reset.mock.invocationCallOrder.at(-1)!)
  receive({ type: 'output', data: 'stale' }, old)
  vi.advanceTimersByTime(5)
  expect(calls.some(([text]: [string]) => text.includes('stale'))).toBe(false)
})

it('draws the last output before the exit line and says the exit code', async () => {
  await vi.dynamicImportSettled()
  run('first')
  receive({ type: 'output', data: 'last-output' })
  expect(state().hasOutput).toBe(true)
  receive({ type: 'exit', code: 3 })
  vi.advanceTimersByTime(1100)
  const writes = browser.term.write.mock.calls.map(([text]: [string]) => text).filter(Boolean)
  expect(writes[0]).toBe('last-output')
  expect(writes[1]).toContain('Process exited with code 3')
  expect(state()).toMatchObject({ status: 'disconnected', error: 'Exited with code 3' })
  expect(browser.ws.send).not.toHaveBeenCalled()
})

it('says why a connection failed', async () => {
  await vi.dynamicImportSettled()
  run('first')
  browser.ws.onerror()
  expect(state()).toMatchObject({ status: 'error', error: 'WebSocket connection failed' })
  run('second')
  receive({ type: 'error', data: 'The CLI is not installed' })
  expect(state()).toMatchObject({ status: 'error', error: 'The CLI is not installed' })
})

it('asks for a redraw when the page is shown again and for nothing while idle', async () => {
  await vi.dynamicImportSettled()
  run('first')
  const { ws } = browser
  const change = (visibilityState: string) => {
    page.page.visibilityState = visibilityState
    page.page.listeners.get('visibilitychange')!({})
  }
  vi.advanceTimersByTime(60_000)
  change('hidden')
  expect(ws.send).not.toHaveBeenCalled()
  change('visible')
  expect(ws.send.mock.calls).toEqual([[JSON.stringify({ type: 'refresh' })]])
  receive({ type: 'exit', code: 0 })
  expect(page.page.listeners.has('visibilitychange')).toBe(false)
})

it('reports what the terminal has drawn once per 32 K characters', async () => {
  await vi.dynamicImportSettled()
  run('first')
  for (const size of [20_000, 20_000, 1_000]) {
    receive({ type: 'output', data: 'x'.repeat(size) })
    vi.advanceTimersByTime(5)
  }
  expect(browser.ws.send.mock.calls).toEqual([[JSON.stringify({ type: 'drawn', total: 40_000 })]])
})

it('sends its size on opening and after the box settled at another one', async () => {
  await vi.dynamicImportSettled()
  run('first')
  browser.ws.onopen()
  expect(state().status).toBe('connected')
  expect(JSON.parse(browser.ws.send.mock.calls[0][0])).toMatchObject({ type: 'resize', cols: 80, rows: 24 })
  browser.resize()
  vi.advanceTimersByTime(200)
  expect(browser.ws.send).toHaveBeenCalledOnce()
})

it('names the engine only while its CLI runs or waits', async () => {
  run('usage')
  expect(terminal.engine).toBe('codex')
  await vi.dynamicImportSettled()
  receive({ type: 'exit', code: 0 })
  expect(terminal.engine).toBe('')
  run('shell', null, '')
  expect(browser.ws.url).toContain('?engine=&command=shell')
  expect(terminal.engine).toBe('')
})
