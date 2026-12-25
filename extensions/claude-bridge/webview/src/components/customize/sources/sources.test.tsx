// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SourceItem, SourceList, SourceOffer, SourceProgress, SourceTransfer } from '@kamin/bridge-contracts/extension-source'

const bridge = vi.hoisted(() => ({
  listSource: vi.fn<() => Promise<SourceList>>(),
  takeFromSource: vi.fn<(source: string, keys: string[]) => Promise<SourceTransfer>>(),
  leaveInSource: vi.fn(async () => {}),
  getSourceOffer: vi.fn<() => Promise<SourceOffer>>(),
  putOffSource: vi.fn(async () => {}),
  progress: (_at: SourceProgress) => {},
  onSourceProgress: (listener: (at: SourceProgress) => void) => { bridge.progress = listener; return () => {} },
}))
const showToast = vi.hoisted(() => vi.fn())
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
vi.mock('../../../signals/toasts', () => ({ showToast }))

const { SourcesPanel } = await import('./SourcesPanel')
const { SourceOfferModal } = await import('./SourceOfferModal')
const { SourceLeftNotice } = await import('./SourceLeftNotice')
const { hasToken } = await import('../../../signals/ui')

const item = (key: string, more: Partial<SourceItem> = {}): SourceItem =>
  ({ key, kind: key.split('/')[0] as SourceItem['kind'], name: key.split('/')[1]!, state: 'new', ...more })
const listOf = (...items: SourceItem[]): SourceList => ({ source: 'claude', items, unreadable: [] })
const lint = item('plugin/lint', { needs: ['marketplace/shop'], hooks: ['Stop'] })
const guard = item('hook/1f', { name: 'PreToolUse · Bash', description: 'node guard.mjs' })

const root = document.createElement('div')
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const show = async (page: preact.JSX.Element) => { await act(() => render(page, root)); await settle() }
const button = (name: string | RegExp) => [...root.querySelectorAll('button')].find(({ textContent }) => typeof name === 'string' ? textContent!.trim() === name : name.test(textContent!))!
const click = async (element: HTMLElement) => { await act(() => element.click()); await settle() }
const box = (key: string) => root.querySelector<HTMLInputElement>(`[data-source-item="${key}"] input`)!
const row = (key: string) => root.querySelector(`[data-source-item="${key}"]`)!.textContent!

beforeEach(() => {
  document.body.append(root)
  vi.clearAllMocks()
  hasToken.value = true
})
afterEach(() => { render(null, root); root.remove() })

it('brings what was chosen with what it needs, and nothing before that', async () => {
  bridge.listSource.mockResolvedValue(listOf(lint, item('marketplace/shop'), item('skill/review')))
  bridge.takeFromSource.mockResolvedValue({ brought: ['plugin/lint', 'marketplace/shop'], failed: [] })
  await show(<SourcesPanel />)
  expect([...root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].some(({ checked }) => checked)).toBe(false)
  expect(button('Bring').disabled).toBe(true)
  await click(box('plugin/lint'))
  expect([box('marketplace/shop').checked, box('marketplace/shop').disabled]).toEqual([true, true])
  expect(row('marketplace/shop')).toContain('needed by lint')
  expect(bridge.takeFromSource).not.toHaveBeenCalled()
  await click(button('Bring 2 items'))
  expect(bridge.takeFromSource).toHaveBeenCalledWith('claude', ['plugin/lint', 'marketplace/shop'])
  expect(root.textContent).toContain('2 items brought.')
})

it('chooses a group without what replaces the person\'s own', async () => {
  bridge.listSource.mockResolvedValue(listOf(item('skill/new'), item('skill/both', { state: 'both' }), item('skill/kept', { state: 'kept' }), item('skill/same', { state: 'same' })))
  await show(<SourcesPanel />)
  await click(root.querySelector<HTMLElement>('section input')!)
  expect(['new', 'both', 'kept'].map(name => box(`skill/${name}`).checked)).toEqual([true, false, false])
  expect(box('skill/same')).toBeNull()
  await click(box('skill/both'))
  await click(button('Bring 2 items'))
  expect(bridge.takeFromSource).toHaveBeenCalledWith('claude', ['skill/new', 'skill/both'])
})

it('shows how far it is, names what did not come, brings only that again, and gives it up', async () => {
  const failure = { key: 'hook/1f', name: guard.name, error: 'The disk is full.' }
  bridge.listSource.mockResolvedValueOnce(listOf(guard, item('skill/review')))
    .mockResolvedValue(listOf({ ...guard, error: failure.error }, item('skill/review', { state: 'same' })))
  let end!: (result: SourceTransfer) => void
  bridge.takeFromSource.mockReturnValueOnce(new Promise(resolve => { end = resolve })).mockResolvedValue({ brought: [], failed: [failure] })
  await show(<SourcesPanel />)
  await click(button('Select all 2'))
  await click(button('Bring 2 items'))
  await act(() => bridge.progress({ source: 'claude', done: 1, total: 2, name: 'review' }))
  expect(root.querySelector('[role=progressbar]')!.textContent).toBe('1 of 2 · review')
  await act(() => end({ brought: ['skill/review'], failed: [failure] }))
  await settle()
  expect(root.querySelector('[role=status]')!.textContent).toContain('PreToolUse · Bash The disk is full.')
  await click(button('Retry'))
  expect(bridge.takeFromSource).toHaveBeenLastCalledWith('claude', ['hook/1f'])
  bridge.listSource.mockResolvedValue(listOf(guard))
  await click(button("Don't bring"))
  expect(bridge.leaveInSource).toHaveBeenCalledWith('claude', ['hook/1f'])
  expect(root.textContent).not.toContain('The disk is full.')
  expect(box('hook/1f').checked).toBe(false)
})

it('filters and finds, and reads the folder only while the page is shown', async () => {
  bridge.listSource.mockResolvedValue(listOf(item('skill/review'), item('skill/deploy', { state: 'changed' }), item('skill/old', { state: 'same' })))
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  await show(<SourcesPanel />)
  expect(bridge.listSource).not.toHaveBeenCalled()
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  const rows = () => [...root.querySelectorAll('[data-source-item]')].map(element => element.getAttribute('data-source-item'))
  await click(button(/^Changed/))
  expect(rows()).toEqual(['skill/deploy'])
  await click(button(/^All/))
  const search = root.querySelector<HTMLInputElement>('input[type=search]')!
  search.value = 'rev'
  await act(() => { search.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(rows()).toEqual(['skill/review'])
})

it('asks at the first start with what was in use selected, and says which hooks do not run', async () => {
  const off = item('plugin/off', { off: true })
  bridge.getSourceOffer.mockResolvedValue({ left: 5, list: listOf(lint, off, item('marketplace/shop'), guard, item('connector/github', { signInAgain: true })) })
  bridge.listSource.mockResolvedValue(listOf(off))
  bridge.takeFromSource.mockResolvedValue({ brought: ['plugin/lint', 'marketplace/shop', 'hook/1f', 'connector/github'], failed: [] })
  await show(<SourceOfferModal />)
  expect(root.querySelector('[role=note]')!.textContent).toBe('These hooks do not run until you bring them:plugin lint: StopPreToolUse · Bash: node guard.mjs')
  expect(box('plugin/off').checked).toBe(false)
  await click(button('Bring 4 items'))
  expect(bridge.takeFromSource).toHaveBeenCalledWith('claude', ['plugin/lint', 'marketplace/shop', 'hook/1f', 'connector/github'])
  expect(root.querySelector('[role=dialog]')).toBeNull()
  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ message: '4 items brought into Bridge. Sign in again in Customize → MCP Servers: github.' }))
  expect(bridge.putOffSource).not.toHaveBeenCalled()
})

it('is put off with one button, stays open for what failed, and does not come before the sign-in', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 1, list: listOf(guard) })
  hasToken.value = false
  await show(<SourceOfferModal />)
  expect(root.querySelector('[role=dialog]')).toBeNull()
  await act(() => { hasToken.value = true })
  await settle()
  bridge.takeFromSource.mockResolvedValue({ brought: [], failed: [{ key: 'hook/1f', name: guard.name, error: 'No.' }] })
  bridge.listSource.mockResolvedValue(listOf({ ...guard, error: 'No.' }))
  await click(button('Bring 1 item'))
  expect(root.querySelector('[role=dialog]')!.textContent).toContain('1 item not brought:')
  await click(button('Not now'))
  expect(bridge.putOffSource).toHaveBeenCalledTimes(1)
  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ message: '1 item not brought. Choose them any time in Customize → Sources.' }))
})

it('keeps saying in Settings what was put off, and opens the choice there', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 2 })
  bridge.listSource.mockResolvedValue(listOf(guard, item('skill/review')))
  await show(<SourceLeftNotice />)
  expect(root.textContent).toContain('2 items from Claude Code are not in Bridge')
  await click(button('Choose…'))
  expect(root.querySelector('[role=dialog]')).not.toBeNull()
  bridge.getSourceOffer.mockResolvedValue({ left: 0 })
  await show(<SourceLeftNotice key="again" />)
  expect(root.textContent).toBe('')
})
