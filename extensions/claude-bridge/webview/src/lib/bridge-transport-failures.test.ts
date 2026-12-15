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

it.each(['disconnect', 'pagehide'])('settles a full budget with one aggregate %s notice', async event => {
  vi.useFakeTimers()
  const window = new EventTarget()
  vi.stubGlobal('window', window)
  const { inv } = await import('./bridge-transport')
  const frames: any[] = []
  host.postMessage.mockImplementation(frame => { if (frame.kind === 'invoke') frames.push(frame) })
  const calls = Array.from({ length: MAX_PENDING_INVOKES }, () => inv('tab:list').catch(error => error))
  if (event === 'disconnect') host.disconnect()
  else window.dispatchEvent(new Event('pagehide'))
  const results = await Promise.all(calls)
  expect(results.every(result => result instanceof Error && /outcome.*unknown/.test(result.message))).toBe(true)
  expect(showToast).toHaveBeenCalledTimes(1)
  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining(String(MAX_PENDING_INVOKES)) }))
  await vi.advanceTimersByTimeAsync(600_000)
  expect(frames).toHaveLength(MAX_PENDING_INVOKES)
  expect(showToast).toHaveBeenCalledTimes(1)
})

it('keeps every human dialog pending beyond the machine deadline and accepts its answer', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', new EventTarget())
  const { inv } = await import('./bridge-transport')
  const frames: any[] = []
  host.postMessage.mockImplementation(frame => { if (frame.kind === 'invoke') frames.push(frame) })
  const calls = ['select-folder', 'open-file-dialog', 'open-image-dialog', 'save-text-as',
    'jsonl:download', 'jsonl:download-all', 'diag:save', 'plugins:install-local'].map(channel => inv(channel).catch(error => error))
  for (const frame of frames) host.receive({ kind: 'invoke-human-wait', generation: frame.generation, id: frame.id, waiting: true })
  await vi.advanceTimersByTimeAsync(600_000)
  expect(showToast).not.toHaveBeenCalled()
  for (const frame of frames) host.receive({ kind: 'invoke-reply', generation: frame.generation, id: frame.id, ok: true, result: 'chosen' })
  expect(await Promise.all(calls)).toEqual(Array(8).fill('chosen'))
})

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
  expect(100_000 - rows).toBeLessThan(600) // fewer than six frames may await paint
  vi.advanceTimersByTime(40)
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
  const expired = frames.at(-1)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(host.postMessage).toHaveBeenCalledWith({ kind: 'invoke-release', generation: expired.generation, id: expired.id })
  expect((await timed as Error).message).toMatch(/outcome.*unknown/i)
  expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Bridge: session:resume', message: expect.stringMatching(/deadline.*outcome.*unknown/i), duration: 0 }))
  const disconnected = inv('workspace:draft:update').catch(error => error)
  host.disconnect()
  expect((await disconnected as Error).message).toMatch(/outcome.*unknown/i)
  expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringMatching(/disconnected.*outcome.*unknown/i), duration: 0 }))
  unsubscribe()
})
