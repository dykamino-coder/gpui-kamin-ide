import { afterEach, expect, it, vi } from 'vitest'
import { MAX_PENDING_INVOKES } from '../../../browser-client/src/invoke-policy'

const host = vi.hoisted(() => ({ receive: (_: any) => {}, disconnect: () => {}, postMessage: vi.fn() }))
vi.mock('./webview-api.js', () => ({ vscodeApi: {
  postMessage: host.postMessage, getState: () => null, setState: () => {},
  onHostMessage: (callback: typeof host.receive) => { host.receive = callback; return () => {} },
  onDisconnect: (callback: typeof host.disconnect) => { host.disconnect = callback; return () => {} },
} }))
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))
import { showToast } from '../signals/toasts'

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); vi.clearAllMocks() })

it('admits a full workspace burst alongside long history and visibly explains every invoke failure class', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', new EventTarget())
  const { inv, sub } = await import('./bridge-transport')
  const frames: any[] = []
  host.postMessage.mockImplementation(frame => { if (frame.kind === 'invoke') frames.push(frame) })
  // All 500 saved tabs may have an initial read, reconnect refresh and save
  // outstanding. History (100,000 entries) must not take any invoke slots.
  const calls = Array.from({ length: 1500 }, (_, i) => inv(i % 3 === 2 ? 'workspace:draft:update' : 'workspace:draft:get', `tab-${i % 500}`))
  let rows = 0
  const unsubscribe = sub('jsonl-entries', (_id, entries) => { rows += (entries as unknown[]).length })
  for (let i = 0; i < 1000; i++) host.receive({ kind: 'event', channel: 'jsonl-entries', args: ['tab-0', Array(100).fill({ type: 'assistant' })] })
  expect(rows).toBe(100_000)
  expect(frames).toHaveLength(1500)
  expect(showToast).not.toHaveBeenCalled()
  while (calls.length < MAX_PENDING_INVOKES) calls.push(inv('tab:list'))
  const overflow = inv('tab:create').catch(error => error)
  expect(frames).toHaveLength(MAX_PENDING_INVOKES)
  expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error', title: 'Bridge: tab:create', message: expect.stringMatching(/capacity.*not sent/i), duration: 0 }))
  expect(await overflow).toBeInstanceOf(Error)
  expect((await overflow as Error).message).toMatch(/capacity.*not sent/i)
  for (const frame of frames) host.receive({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: true, result: [] })
  await Promise.all(calls)

  const denied = inv('tab:create')
  const last = frames.at(-1)
  host.receive({ kind: 'invoke-reply', id: last.id, generation: last.generation, ok: false, errorCode: 'INVOKE_CAPACITY', error: 'Host invoke capacity reached; command was not executed' })
  await expect(denied).rejects.toThrow(/Host invoke capacity/)
  expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringContaining('not executed'), duration: 0 }))
  const timed = inv('session:resume').catch(error => error)
  await vi.advanceTimersByTimeAsync(300_000)
  expect((await timed as Error).message).toMatch(/outcome.*unknown/i)
  expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Bridge: session:resume', message: expect.stringMatching(/deadline.*outcome.*unknown/i), duration: 0 }))
  const disconnected = inv('workspace:draft:update').catch(error => error)
  host.disconnect()
  expect((await disconnected as Error).message).toMatch(/outcome.*unknown/i)
  expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringMatching(/disconnected.*outcome.*unknown/i), duration: 0 }))
  unsubscribe()
})
