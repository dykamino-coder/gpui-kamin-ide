import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/headless'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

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
