// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { useSyncedData, type SyncedDataHandle } from './useSyncedData'

const { request, forceSync } = vi.hoisted(() => ({ request: vi.fn(), forceSync: vi.fn() }))
vi.mock('../../../lib/server-fetch', () => ({ serverFetch: request }))
vi.mock('../../../hooks/useBridge', () => ({
  useBridge: () => ({ forceSync, getConfig: async () => ({ serverUrl: 'ws://example.invalid', token: 'fixture' }) }),
}))

const root = document.createElement('div')
let view: SyncedDataHandle
function Probe() {
  view = useSyncedData()
  return null
}
const tree = (basePath: string) => ({ ok: true, data: { basePath, user: { tree: [] }, projects: [] } })
const file = (content: string) => ({ ok: true, data: { content } })
const open = (label: string) => view.openFile({ label, absPath: '/' + label })

beforeEach(async () => {
  Object.defineProperty(window.crypto, 'subtle', { configurable: true, value: { digest: async () => new ArrayBuffer(32) } })
  request.mockReset().mockResolvedValueOnce(tree('initial'))
  await act(() => render(<Probe />, root))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(view.error).toBeNull()
  expect(view.data?.basePath).toBe('initial')
})
afterEach(() => {
  render(null, root)
  Reflect.deleteProperty(window.crypto, 'subtle')
})

function holdNext() {
  let resolve!: (response: unknown) => void
  const response = new Promise(done => { resolve = done })
  let start!: () => void
  const started = new Promise<void>(done => { start = done })
  request.mockImplementationOnce(() => { start(); return response })
  return { started, resolve }
}

it('never displays the previous file under the current path', async () => {
  const first = holdNext()
  const pending = open('a')
  await first.started
  request.mockResolvedValueOnce(file('second'))
  await act(() => open('b'))
  first.resolve(file('first'))
  await act(() => pending)
  expect(view.selected?.label).toBe('b')
  expect(view.fileData?.content).toBe('second')
})

it('keeps the loading state and errors scoped to the selected file', async () => {
  const first = holdNext()
  const pending = open('a')
  await first.started
  const second = holdNext()
  const current = open('b')
  await second.started
  first.resolve({ ok: false, error: 'previous file missing' })
  await act(() => pending)
  expect(view.fileError).toBeNull()
  expect(view.fileLoading).toBe(true)
  second.resolve(file('current'))
  await act(() => current)
  expect(view.fileLoading).toBe(false)
})

it('ignores the old tree when two refreshes finish in reverse order', async () => {
  const first = holdNext()
  const pending = view.load()
  await first.started
  request.mockResolvedValueOnce(tree('new'))
  await act(() => view.load())
  first.resolve(tree('old'))
  await act(() => pending)
  expect(view.data?.basePath).toBe('new')
})

it('a superseded force sync cannot launch an extra read after the latest refresh', async () => {
  let finish!: () => void
  forceSync.mockImplementationOnce(() => new Promise(done => { finish = () => done({ ok: true }) }))
  const pending = view.forceSyncAndLoad()
  request.mockResolvedValueOnce(tree('current'))
  await act(() => view.load())
  finish()
  await act(() => pending)
  expect(request).toHaveBeenCalledTimes(2)
  expect(view.data?.basePath).toBe('current')
  expect(view.error).toBeNull()
})
