// @vitest-environment jsdom
// What the server would not say about the streaming settings is told, not
// covered by the defaults, and a switch the server did not take goes back.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StreamingSettings } from './StreamingSettings'
import { useTokenIdentity } from './useTokenIdentity'

type Answer = { ok: boolean; status: number; data: unknown; error?: string }
const good = (data: unknown): Answer => ({ ok: true, status: 200, data })
const bad = (status: number, error: string): Answer => ({ ok: false, status, data: null, error })
const api = vi.hoisted(() => ({ serverFetch: vi.fn(), toast: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => api }))
vi.mock('../../../lib/webview-api', () => ({ isBrowserHost: () => false }))
vi.mock('../../../signals/toasts', () => ({ showToast: api.toast }))

let resolved: Answer, settings: Answer, saved: Answer
const root = document.createElement('div')
const switches = () => [...root.querySelectorAll<HTMLInputElement>('input[type=checkbox], [role=switch]')]
const on = (one: HTMLElement) => one.getAttribute('aria-checked') === 'true' || (one as HTMLInputElement).checked === true
const alert = () => root.querySelector('[role=alert]')?.textContent
/** An answer draws, what is drawn asks for the next one. */
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await vi.advanceTimersByTimeAsync(10_000) }) }
const retry = async () => {
  act(() => { root.querySelector<HTMLButtonElement>('[role=alert] button')!.click() })
  await settle()
}

function Page() {
  return <StreamingSettings serverUrl="ws://host.test" identity={useTokenIdentity('ws://host.test', 'token')} />
}
async function open() {
  await act(async () => { render(<Page />, root) })
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  resolved = good({ id: 'me', name: 'Ann' })
  settings = good({ enabled: true, showSideQuests: true })
  saved = good({})
  api.toast.mockClear()
  api.serverFetch.mockReset().mockImplementation(async (_base: string, path: string, init?: { method: string }) =>
    path.endsWith('/resolve') ? resolved : init?.method === 'PUT' ? saved : settings)
})
afterEach(() => {
  act(() => render(null, root))
  vi.useRealTimers()
})

it('shows what the server keeps', async () => {
  await open()
  expect(switches().map(on)).toEqual([true, true, true])
  expect(alert()).toBeUndefined()
})

it('says why the settings could not be read, and reads them again', async () => {
  settings = bad(500, 'the store is locked')
  await open()
  expect(alert()).toContain('Could not load: the store is locked')
  expect(switches()).toEqual([])
  settings = good({ enabled: false })
  await retry()
  expect(alert()).toBeUndefined()
  expect(switches().map(on)).toEqual([false])
})

it('tells a server that did not answer from a token it does not know', async () => {
  resolved = bad(503, 'starting')
  await open()
  expect(alert()).toContain('starting')
  resolved = good({ id: 'me' })
  await retry()
  expect(switches()).toHaveLength(3)

  act(() => render(null, root))
  resolved = bad(404, 'unknown token')
  await open()
  expect(alert()).toBeUndefined()
  expect(root.textContent).toContain('Connect with a valid token')
})

it('puts a switch back when the server did not take it', async () => {
  await open()
  saved = bad(500, 'disk full')
  act(() => { switches()[0]!.click() })
  expect(switches().map(on)).toEqual([false])
  await settle()
  expect(switches().map(on)).toEqual([true, true, true])
  expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Setting not saved', message: expect.stringContaining('disk full') }))
})
