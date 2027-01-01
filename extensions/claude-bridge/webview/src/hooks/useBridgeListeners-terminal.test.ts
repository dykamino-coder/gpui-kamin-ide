import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/headless'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { NotSentError } from '@kamin/bridge-browser-client/not-sent'

const effects = vi.hoisted(() => [] as Array<() => void>)
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => effects.push(fn()) }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
import { useBridgeListeners } from './useBridgeListeners'
import { terminalRegistry, cancelTerminalOutput, createTerminalEntry } from '../signals/terminal-registry'

let terminal: Terminal
let listeners: Map<string, (...args: any[]) => void>
let frames: FrameRequestCallback[]
let calls: Array<[string, unknown[]]>
beforeEach(() => {
  calls = []
  frames = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  listeners = new Map()
  terminal = new Terminal({ allowProposedApi: true })
  terminalRegistry.set('a', createTerminalEntry(terminal as unknown as BrowserTerminal, {} as FitAddon))
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => { listeners.set(name, callback); return () => {} }
    return (...args: unknown[]) => { calls.push([name, args]); return Promise.resolve(name === 'listTabs' ? [] : null) }
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
})
afterEach(() => {
  for (const cleanup of effects.splice(0)) cleanup()
  for (const entry of terminalRegistry.values()) cancelTerminalOutput(entry)
  terminalRegistry.clear()
  terminal.dispose()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('flushes ordered PTY output when a hidden browser never runs animation frames', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  listeners.get('onOutput')!('a', 'restored ')
  listeners.get('onOutput')!('a', 'session')
  await vi.advanceTimersByTimeAsync(1000)
  expect(terminalRegistry.get('a')!.pendingOutput).toEqual([])
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('restored session')
  for (const frame of frames.splice(0)) frame(0)
  await vi.advanceTimersByTimeAsync(1000)
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('restored session')
})

it('does not let a callback from a replaced terminal consume the new terminal output', () => {
  listeners.get('onOutput')!('a', 'old')
  const oldFrame = frames.shift()!
  const replacement = { ...terminalRegistry.get('a')!, pendingOutput: ['new'], rafHandle: null }
  terminalRegistry.set('a', replacement)
  oldFrame(0)
  expect(replacement.pendingOutput).toEqual(['new'])
})
async function output(data: string): Promise<void> {
  listeners.get('onOutput')!('a', data)
  for (const frame of frames.splice(0)) frame(0)
  await new Promise<void>(resolve => terminal.write('', resolve))
}

it('routes split mouse modes through actual output batching and clears them for a new PTY', async () => {
  await output('\x1b[?1049h\x1b[?10')
  await output('02;1006happ')
  expect(terminal.buffer.active.type).toBe('alternate')
  expect(terminal.modes.mouseTrackingMode).toBe('drag')
  listeners.get('onConsoleReset')!('a')
  await output('new PTY')
  expect(terminal.buffer.active.type).toBe('normal')
  expect(terminal.modes.mouseTrackingMode).toBe('none')
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('new PTY')
})

const line = (row: number) => terminal.buffer.active.getLine(row)?.translateToString(true)

it('the whole console replaces what is drawn, and live output continues it', async () => {
  await output('one ')
  // Still inside xterm when the answer comes: it must not be drawn after it.
  listeners.get('onOutput')!('a', 'two \x1b[3')
  for (const frame of frames.splice(0)) frame(0)
  listeners.get('onOutput')!('a', 'one two three', undefined, true)
  await output(' four')
  expect(line(0)).toBe('one two three four')
  expect(line(1)).toBe('')
})

it('asks for the consoles it draws when output of them did not arrive', async () => {
  const { consoleWhole, noteConsoleWhole } = await import('../signals/terminal-cold')
  const asked = () => calls.filter(([name]) => name === 'attachConsole').map(([, args]) => args[0])
  noteConsoleWhole('not drawn')
  listeners.get('onOutputMissed')!(['a', 'not drawn'])
  expect(asked()).toEqual(['a'])
  expect(consoleWhole('not drawn'), 'asked for when its console is shown').toBe(false)
})

it('the picture of a page is a new one only when the console on it has all it missed', async () => {
  const { activeTabId } = await import('../signals/tabs')
  const awaits = () => (globalThis as { __kaminAwaits?: () => Promise<void> | undefined }).__kaminAwaits!()
  activeTabId.value = 'a'
  listeners.get('onOutput')!('a', 'before', undefined, true)
  for (const frame of frames.splice(0)) frame(0)
  await vi.waitFor(() => expect(awaits()).toBeUndefined())
  listeners.get('onOutputMissed')!(['a'])
  let current = false
  const waited = awaits()!.then(() => { current = true })
  await output(' live')
  expect(current, 'what follows a gap does not close it').toBe(false)
  listeners.get('onOutput')!('a', 'before and after', undefined, true)
  await Promise.resolve()
  expect(current, 'it is here, and not read yet').toBe(false)
  for (const frame of frames.splice(0)) frame(0)
  await waited
  expect(line(0)).toBe('before and after')
  expect(awaits()).toBeUndefined()
  // A server out of reach: the last text is better than none.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  listeners.get('onOutputMissed')!(['a'])
  const late = awaits()!
  await vi.advanceTimersByTimeAsync(1_500)
  await late
  activeTabId.value = null
})

it('a console mounted before the page listens is asked for once it does; a whole one is not', async () => {
  const { askConsole } = await import('../signals/terminal-cold')
  const asked = () => calls.filter(([name]) => name === 'attachConsole').map(([, args]) => args[0])
  askConsole('a')
  expect(asked()).toEqual(['a'])
  await output('')
  listeners.get('onOutput')!('a', 'text', undefined, true)
  askConsole('a')
  expect(asked()).toEqual(['a'])
  for (const cleanup of effects.splice(0)) cleanup()
  askConsole('late')
  const bridge = new Proxy({}, { get: (_, name: string) => name.startsWith('on') ? () => () => {}
    : (...args: unknown[]) => { calls.push([name, args]); return Promise.resolve(name === 'listTabs' ? [] : null) } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  expect(asked()).toEqual(['a', 'late'])
})

it('reports stamped console output to the host once xterm has parsed it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  listeners.get('onOutput')!('a', 'stamped', 7)
  const drawn = () => calls.filter(([name]) => name === 'reportTerminalDrawn').map(([, args]) => args)
  expect(drawn()).toEqual([])
  await vi.advanceTimersByTimeAsync(1000)
  expect(drawn()).toEqual([['a', 7]])
})
it('holds the output of a console with no live terminal while this view hosts consoles', async () => {
  const { hostConsoles, takeColdOutput, dropColdOutput } = await import('../signals/terminal-cold')
  listeners.get('onOutput')!('cold', 'ignored: no console here')
  expect(takeColdOutput('cold')).toBeUndefined()
  const release = hostConsoles()
  try {
    listeners.get('onOutput')!('cold', 'kept', 3)
    listeners.get('onExit')!('cold', 1)
    const held = takeColdOutput('cold')!
    expect(held.chunks[0]).toEqual({ data: 'kept', mark: 3 })
    expect(held.chunks.map((c) => c.data).join('')).toContain('Session exited with code 1')
    expect(held.needsClear).toBe(true)
  } finally { release(); dropColdOutput('cold') }
})

it('a page that has ended hides without an error: its consoles cannot be reported any more', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  for (const cleanup of effects.splice(0)) cleanup()
  const page = { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() }
  vi.stubGlobal('document', page)
  let ended = false
  const bridge = new Proxy({}, { get: (_, name: string) => name.startsWith('on')
    ? (callback: (...args: any[]) => void) => { listeners.set(name, callback); return () => {} }
    : (...args: unknown[]) => {
      if (ended) throw new NotSentError('page-closed')
      calls.push([name, args])
      return Promise.resolve(name === 'listTabs' ? [] : null)
    } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false }, 'chat')
  listeners.get('onOutput')!('a', 'stamped', 7)
  await vi.advanceTimersByTimeAsync(1000)
  expect(calls.filter(([name]) => name === 'reportTerminalDrawn').map(([, args]) => args)).toEqual([['a', 7]])
  const onVisibility = page.addEventListener.mock.calls.find(([name]) => name === 'visibilitychange')![1] as () => void
  ended = true
  page.visibilityState = 'hidden' // the browser hides the document after pagehide
  expect(onVisibility).not.toThrow()
})
